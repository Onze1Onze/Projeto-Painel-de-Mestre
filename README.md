# Painel de Mestre — Owlbear Rodeo

Extensão leve para visualizar fichas da planilha automática Êxodo dentro do Owlbear Rodeo.

## O que faz

- O mestre adiciona uma planilha pelo link do Google Sheets.
- Os links ficam salvos nos metadados compartilhados da sala do Owlbear.
- Cada ficha aparece como um cartão com nome, classe, origem, NEX e barras de PV, SAN e PE.
- Ao abrir um cartão, o mestre vê atributos, combate e perícias destacadas.
- Os dados são atualizados automaticamente a cada 20 segundos; também existe atualização manual.
- O painel é somente leitura e fica disponível apenas para o mestre.

## Requisito da planilha

A planilha precisa estar compartilhada como **Qualquer pessoa com o link — Leitor**. O painel lê a aba `Informações de Agente` e utiliza os endereços definidos no mapa de células da ficha Êxodo:

- Identidade: `D3`, `J3`, `D4`, `J4`, `P3`, `T4`
- Recursos: PV `M9/Q9`, SAN `F9/J9`, PE `T9/X9`
- Atributos: `C8`, `C10`, `C12`, `C14`, `C16`
- Combate: `F16`, `J16`, `L16`
- Perícias: nomes `AA10:AA37`, totais `AG10:AG37`

Cole preferencialmente o link copiado enquanto a aba **Informações de Agente** estiver selecionada. O `gid` presente no link será respeitado. Se o link não tiver `gid`, a extensão tenta localizar a aba pelo nome interno identificado na ficha analisada.

## Desenvolvimento

Requer Node.js 20 ou superior.

```sh
npm install
npm run dev
```

Adicione `http://localhost:5173/manifest.json` como extensão no perfil do Owlbear Rodeo e habilite-a na sala.

```sh
npm run build
```

O resultado de produção fica em `dist/`. Hospede o conteúdo dessa pasta em HTTPS e use a URL pública de `manifest.json` para instalar a extensão.

## Dados e privacidade

A extensão não grava os valores das fichas no Owlbear. Apenas os links das planilhas são armazenados nos metadados da sala. A leitura é feita diretamente no navegador, sem servidor intermediário. Por isso, somente planilhas liberadas para leitura por link podem ser carregadas.
