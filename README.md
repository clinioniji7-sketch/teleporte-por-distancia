# Teleporte por Distância — Foundry VTT v14

Módulo independente de sistema para teleportar um token até uma distância escolhida em metros, com seleção de efeito visual a cada uso.

## Uso

1. Selecione exatamente um token.
2. Abra os controles de Token na barra esquerda.
3. Clique em **Teleporte por Distância**.
4. Informe a distância máxima em metros.
5. Escolha: **Instantâneo**, **Dissolver**, **Clarão** ou **Distorção Espacial**.
6. Clique no destino dentro do círculo de alcance.
7. Pressione **ESC** ou clique com o botão direito para cancelar.

O destino é ajustado à grade e a distância é medida entre o centro da posição inicial e o centro da posição final.

## Efeitos

Os efeitos são nativos e não dependem de JB2A ou Sequencer.

## API opcional

```js
await game.modules.get("teleporte-por-distancia").api.start({ distance: 12 });
```

Com estilo fixo:

```js
await game.modules.get("teleporte-por-distancia").api.start({
  distance: 12,
  style: "warp"
});
```

Estilos: `instant`, `dissolve`, `flash` e `warp`.

## Instalação pelo Foundry VTT

Manifesto:

`https://raw.githubusercontent.com/clinioniji7-sketch/teleporte-por-distancia/main/module.json`
