const MODULE_ID = "teleporte-por-distancia";
let teleportState = null;

const TELEPORT_STYLES = {
  instant: { label: "Instantâneo (sem animação)" },
  dissolve: { label: "Dissolver" },
  flash: { label: "Clarão" },
  warp: { label: "Distorção Espacial" }
};

Hooks.once("ready", () => {
  game.modules.get(MODULE_ID).api = {
    start: startTeleport,
    cancel: cancelTeleport,
    styles: TELEPORT_STYLES
  };
  console.log(`${MODULE_ID} | Pronto.`);
});

Hooks.on("getSceneControlButtons", controls => {
  const tokenControls = controls.tokens;
  if (!tokenControls?.tools) return;

  tokenControls.tools[MODULE_ID] = {
    name: MODULE_ID,
    title: "Teleporte por Distância",
    icon: "fa-solid fa-person-running",
    order: Object.keys(tokenControls.tools).length,
    button: true,
    visible: true,
    onChange: () => startTeleport()
  };
});

Hooks.on("canvasTearDown", () => cancelTeleport(false));

async function startTeleport(options = {}) {
  if (!canvas?.ready) return ui.notifications.warn("O mapa ainda não está pronto.");

  cancelTeleport(false);

  const controlled = canvas.tokens?.controlled ?? [];
  if (controlled.length !== 1) {
    return ui.notifications.warn("Selecione exatamente 1 token antes de usar o teleporte.");
  }

  const token = controlled[0];
  if (!token.document?.isOwner && !game.user.isGM) {
    return ui.notifications.warn("Você não tem permissão para mover este token.");
  }

  let meters = Number(options.distance ?? options.meters);
  let style = normalizeStyle(options.style);

  if (!Number.isFinite(meters) || meters <= 0 || !style) {
    const presetDistance = Number.isFinite(meters) && meters > 0 ? meters : 6;

    const result = await foundry.applications.api.DialogV2.input({
      window: { title: "Teleporte por Distância" },
      content: `
        <div class="form-group">
          <label>Distância máxima</label>
          <div class="form-fields">
            <input type="number" name="distance" value="${presetDistance}" min="0.1" step="0.1" autofocus>
            <span>m</span>
          </div>
          <p class="hint">Escolha a distância máxima do teleporte em metros.</p>
        </div>
        <div class="form-group">
          <label>Estilo do teleporte</label>
          <div class="form-fields">
            <select name="style">
              ${Object.entries(TELEPORT_STYLES).map(([key, data]) =>
                `<option value="${key}" ${key === (style ?? "warp") ? "selected" : ""}>${data.label}</option>`
              ).join("")}
            </select>
          </div>
        </div>`,
      ok: { label: "Escolher destino", icon: "fa-solid fa-location-crosshairs" },
      rejectClose: false,
      modal: true
    });

    if (!result) return;

    // Foundry VTT v14 DialogV2.input devolve os campos diretamente como propriedades.
    // Os fallbacks abaixo mantêm compatibilidade com outras representações de FormDataExtended.
    const distanceValue = result.distance ?? result.object?.distance ?? result.data?.distance ?? result.get?.("distance");
    const styleValue = result.style ?? result.object?.style ?? result.data?.style ?? result.get?.("style");

    meters = Number(distanceValue);
    style = normalizeStyle(styleValue) ?? "warp";

    if (!Number.isFinite(meters) || meters <= 0) {
      console.warn(`${MODULE_ID} | Valor recebido do diálogo:`, result);
      return ui.notifications.error("Informe uma distância maior que zero.");
    }
  }

  style ??= "warp";

  const maxSceneDistance = metersToSceneUnits(meters);
  const radiusPx = sceneUnitsToPixels(maxSceneDistance);
  if (!Number.isFinite(radiusPx) || radiusPx <= 0) {
    return ui.notifications.error("Não foi possível calcular o alcance. Verifique a configuração de grade da cena.");
  }

  const origin = tokenCenter(token);
  const graphics = drawRange(origin, radiusPx);

  teleportState = {
    tokenId: token.id,
    meters,
    style,
    maxSceneDistance,
    origin,
    graphics,
    priorCursor: canvas.app.view.style.cursor
  };

  teleportState.onPointerMove = event => updateCursor(event);
  teleportState.onPointerDown = event => handleDestination(event);
  teleportState.onKeyDown = event => {
    if (event.key === "Escape") cancelTeleport();
  };

  canvas.stage.eventMode = "static";
  canvas.stage.on("pointermove", teleportState.onPointerMove);
  canvas.stage.on("pointerdown", teleportState.onPointerDown);
  window.addEventListener("keydown", teleportState.onKeyDown);
  canvas.app.view.style.cursor = "crosshair";

  ui.notifications.info(`Teleporte ativado: até ${formatNumber(meters)} m • ${TELEPORT_STYLES[style].label}. ESC cancela.`);
}

async function handleDestination(event) {
  const state = teleportState;
  if (!state) return;
  if (event.button === 2) return cancelTeleport();
  if (event.button !== 0) return;

  event.stopPropagation?.();

  const token = canvas.tokens?.get(state.tokenId);
  if (!token) {
    cancelTeleport(false);
    return ui.notifications.error("O token selecionado não está mais disponível.");
  }

  const point = event.getLocalPosition(canvas.stage);
  const raw = { x: point.x - token.w / 2, y: point.y - token.h / 2 };
  const snapped = token.getSnappedPosition(raw);
  const dest = { x: snapped.x + token.w / 2, y: snapped.y + token.h / 2 };

  const distance = measureSceneDistance(state.origin, dest);
  if (distance > state.maxSceneDistance + 1e-6) {
    return ui.notifications.warn(`Destino fora do alcance: ${formatNumber(sceneUnitsToMeters(distance))} m. Máximo: ${formatNumber(state.meters)} m.`);
  }

  if (!isTokenInsideScene(token, snapped)) {
    return ui.notifications.warn("O token não pode ser teleportado para fora dos limites da cena.");
  }

  cancelTeleport(false);

  try {
    await performTeleport(token, snapped, state.style, state.origin, dest);
    ui.notifications.info(`Teleportado ${formatNumber(sceneUnitsToMeters(distance))} m • ${TELEPORT_STYLES[state.style].label}.`);
  } catch (error) {
    console.error(`${MODULE_ID} | Falha ao teleportar`, error);
    restoreTokenVisual(token);
    ui.notifications.error("Não foi possível mover o token. Veja o console (F12) para detalhes.");
  }
}

async function performTeleport(token, pos, style, origin, dest) {
  if (style === "instant") {
    await token.document.update({ x: pos.x, y: pos.y }, { animate: false });
    return;
  }

  const visual = getTokenVisual(token);
  const alpha = visual?.alpha ?? 1;

  try {
    if (style === "dissolve") {
      await Promise.all([animateAlpha(visual, alpha, 0, 260), spawnDissolve(origin, Math.max(token.w, token.h) * 0.55, false)]);
      await token.document.update({ x: pos.x, y: pos.y }, { animate: false });
      await sleep(40);
      await Promise.all([animateAlpha(visual, 0, alpha, 300), spawnDissolve(dest, Math.max(token.w, token.h) * 0.55, true)]);
      return;
    }

    if (style === "flash") {
      await Promise.all([animateAlpha(visual, alpha, 0, 120), spawnFlash(origin, Math.max(token.w, token.h) * 0.7)]);
      await token.document.update({ x: pos.x, y: pos.y }, { animate: false });
      await sleep(35);
      await Promise.all([animateAlpha(visual, 0, alpha, 150), spawnFlash(dest, Math.max(token.w, token.h) * 0.7)]);
      return;
    }

    await Promise.all([animateAlpha(visual, alpha, 0, 220), spawnWarp(origin, Math.max(token.w, token.h) * 0.75, false)]);
    await token.document.update({ x: pos.x, y: pos.y }, { animate: false });
    await sleep(45);
    await Promise.all([animateAlpha(visual, 0, alpha, 240), spawnWarp(dest, Math.max(token.w, token.h) * 0.75, true)]);
  } finally {
    if (visual) visual.alpha = alpha;
  }
}

function updateCursor(event) {
  const s = teleportState;
  if (!s) return;
  const token = canvas.tokens?.get(s.tokenId);
  if (!token) return;

  const p = event.getLocalPosition(canvas.stage);
  const raw = { x: p.x - token.w / 2, y: p.y - token.h / 2 };
  const snap = token.getSnappedPosition(raw);
  const dest = { x: snap.x + token.w / 2, y: snap.y + token.h / 2 };
  const d = measureSceneDistance(s.origin, dest);
  canvas.app.view.style.cursor = d <= s.maxSceneDistance + 1e-6 && isTokenInsideScene(token, snap) ? "crosshair" : "not-allowed";
}

function drawRange(o, r) {
  const g = new PIXI.Graphics();
  g.circle(o.x, o.y, r);
  g.fill({ color: 0x4aa3ff, alpha: 0.12 });
  g.stroke({ color: 0x4aa3ff, width: 3, alpha: 0.9 });
  g.eventMode = "none";
  canvas.interface.addChild(g);
  return g;
}

async function spawnFlash(c, r) {
  const g = new PIXI.Graphics();
  g.eventMode = "none";
  canvas.interface.addChild(g);
  return animate(360, t => {
    const e = easeOutCubic(t), rr = r * (0.15 + e * 1.35), a = Math.max(0, 1 - t);
    g.clear();
    g.circle(c.x, c.y, rr);
    g.fill({ color: 0xffffff, alpha: 0.6 * a });
    g.circle(c.x, c.y, rr * 1.15);
    g.stroke({ color: 0xffe58a, width: Math.max(2, r * 0.035), alpha: 0.9 * a });
  }, g);
}

async function spawnWarp(c, r, arriving) {
  const g = new PIXI.Graphics();
  g.eventMode = "none";
  canvas.interface.addChild(g);
  return animate(430, t => {
    const p = arriving ? easeOutCubic(t) : easeInCubic(t);
    const a = Math.sin(Math.PI * t);
    g.clear();
    for (let i = 0; i < 4; i++) {
      const phase = i / 4;
      const k = arriving ? Math.min(1, Math.max(0, p + phase * 0.23)) : Math.max(0.05, 1 - p + phase * 0.18);
      const rr = r * (0.12 + k * 1.15);
      g.circle(c.x, c.y, rr);
      g.stroke({ color: i % 2 ? 0x8f7cff : 0x58d6ff, width: Math.max(2, r * 0.025), alpha: a * (0.9 - i * 0.13) });
    }
    g.circle(c.x, c.y, r * (0.18 + Math.abs(0.5 - t) * 0.2));
    g.fill({ color: 0x5936a8, alpha: a * 0.18 });
  }, g);
}

async function spawnDissolve(c, r, arriving) {
  const cont = new PIXI.Container();
  cont.eventMode = "none";
  canvas.interface.addChild(cont);
  const particles = Array.from({ length: 22 }, (_, i) => {
    const p = new PIXI.Graphics();
    const size = Math.max(2, r * (0.018 + Math.random() * 0.025));
    p.circle(0, 0, size);
    p.fill({ color: i % 2 ? 0x8bc5ff : 0xd7ecff, alpha: 0.9 });
    cont.addChild(p);
    const angle = Math.random() * Math.PI * 2, spread = r * (0.15 + Math.random() * 0.8);
    return { sprite: p, dx: Math.cos(angle) * spread, dy: Math.sin(angle) * spread, delay: Math.random() * 0.25 };
  });
  cont.position.set(c.x, c.y);
  return animate(390, t => {
    for (const p of particles) {
      const lt = Math.min(1, Math.max(0, (t - p.delay) / (1 - p.delay)));
      const travel = arriving ? 1 - easeOutCubic(lt) : easeOutCubic(lt);
      p.sprite.position.set(p.dx * travel, p.dy * travel);
      p.sprite.alpha = Math.sin(Math.PI * lt);
    }
  }, cont);
}

function animateAlpha(obj, from, to, d) {
  if (!obj) return sleep(d);
  return animate(d, t => { obj.alpha = from + (to - from) * easeInOutCubic(t); });
}

function animate(duration, onFrame, destroyable = null) {
  return new Promise(resolve => {
    const start = performance.now();
    const tick = now => {
      const t = Math.min(1, (now - start) / duration);
      try { onFrame(t); } catch (e) { console.warn(`${MODULE_ID} | Erro em efeito visual`, e); }
      if (t < 1) requestAnimationFrame(tick);
      else {
        if (destroyable && !destroyable.destroyed) destroyable.destroy({ children: true });
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInCubic(t) { return t * t * t; }
function easeInOutCubic(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
function getTokenVisual(t) { return t.mesh ?? t.sprite ?? t; }
function restoreTokenVisual(t) { const v = getTokenVisual(t); if (v) v.alpha = t.document?.alpha ?? 1; }

function cancelTeleport(notice = true) {
  const s = teleportState;
  if (!s) return;
  try {
    if (s.onPointerMove) canvas.stage.off("pointermove", s.onPointerMove);
    if (s.onPointerDown) canvas.stage.off("pointerdown", s.onPointerDown);
    if (s.onKeyDown) window.removeEventListener("keydown", s.onKeyDown);
    if (s.graphics && !s.graphics.destroyed) s.graphics.destroy();
    if (canvas?.app?.view) canvas.app.view.style.cursor = s.priorCursor ?? "";
  } catch (e) {
    console.warn(`${MODULE_ID} | Erro ao encerrar modo de teleporte`, e);
  }
  teleportState = null;
  if (notice) ui.notifications.info("Teleporte cancelado.");
}

function tokenCenter(t) { return { x: t.document.x + t.w / 2, y: t.document.y + t.h / 2 }; }
function measureSceneDistance(a, b) { return Math.hypot(b.x - a.x, b.y - a.y) / canvas.dimensions.distancePixels; }
function sceneUnitsToPixels(d) { return d * canvas.dimensions.distancePixels; }
function metersToSceneUnits(m) {
  const u = normalizeUnits(canvas.scene?.grid?.units ?? canvas.dimensions?.units ?? "");
  if (["ft", "feet", "foot", "pé", "pés", "pes"].includes(u)) return m * 3.280839895;
  if (["km", "quilometro", "quilometros", "quilômetro", "quilômetros"].includes(u)) return m / 1000;
  if (["cm", "centimetro", "centimetros", "centímetro", "centímetros"].includes(u)) return m * 100;
  return m;
}
function sceneUnitsToMeters(d) {
  const u = normalizeUnits(canvas.scene?.grid?.units ?? canvas.dimensions?.units ?? "");
  if (["ft", "feet", "foot", "pé", "pés", "pes"].includes(u)) return d / 3.280839895;
  if (["km", "quilometro", "quilometros", "quilômetro", "quilômetros"].includes(u)) return d * 1000;
  if (["cm", "centimetro", "centimetros", "centímetro", "centímetros"].includes(u)) return d / 100;
  return d;
}
function normalizeUnits(v) { return String(v ?? "").trim().toLowerCase(); }
function normalizeStyle(v) { const s = String(v ?? "").trim().toLowerCase(); return TELEPORT_STYLES[s] ? s : null; }
function isTokenInsideScene(t, p) {
  const r = canvas.dimensions.sceneRect;
  return p.x >= r.x && p.y >= r.y && p.x + t.w <= r.x + r.width && p.y + t.h <= r.y + r.height;
}
function formatNumber(v) { return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(v); }
