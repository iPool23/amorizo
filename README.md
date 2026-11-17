<p align="center">
  <img src="assets/icons/128x128.png" width="128" alt="Amorizo">
</p>
<h1 align="center">Amorizo</h1>

Una mascota pixel art que vive en el escritorio de Windows y que se cría en
pareja. Este repositorio es el **código fuente de la app de escritorio**
(Electron) que se publica en la Microsoft Store como «Amorizo: mascota virtual
para parejas»: https://apps.microsoft.com/detail/9NPKQ4WMCPWT

- Respira, parpadea, sigue el cursor, se duerme si lo dejas solo y te manda
  corazones cuando lo tocas. Doble clic abre su chat; clic derecho, su menú.
- Con tu propia clave de la API de Claude (Anthropic) conversa contigo y
  recuerda lo que le cuentas. La clave se guarda cifrada en tu computadora.
- Con una cuenta en la web de la pareja comparte la mascota, el chat y los
  avisos con tu pareja. El servidor web es un servicio aparte y no está en este
  repositorio.

## Probarlo

```bash
npm install
npm start
```

## Armar los instaladores

```bash
npm run build:win:x64       # instalador NSIS
npm run empaquetar-store    # paquete MSIX para la Microsoft Store
npm run icons               # vuelve a dibujar los íconos desde src/pixel-art.js
```

## Licencia

AGPL-3.0-only (ver `LICENSE`). Amorizo es una obra derivada de
[Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) de
rullerzhou-afk (ver `NOTICE.md`). Las fuentes Pixelify Sans van con su propia
licencia OFL (`assets/fonts/PixelifySans-OFL.txt`).

Política de privacidad: https://erizo.pooldeza.com/privacidad
