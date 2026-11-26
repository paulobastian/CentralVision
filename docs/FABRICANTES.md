# Como adicionar um novo fabricante

O suporte a marcas é feito por **drivers** declarativos em `apps/server/src/modules/drivers/`. Um driver informa portas padrão, capacidades, caminhos RTSP a testar e orientações exibidas no cadastro. Todo o resto (detecção, testes, streaming, gravação, movimento, PTZ via ONVIF) é reaproveitado.

## 1. Crie o arquivo do driver

`apps/server/src/modules/drivers/minha-marca.ts`:

```ts
import type { CameraDriver } from "./types.js";

export const minhaMarcaDriver: CameraDriver = {
  id: "minha-marca",               // valor salvo em cameras.vendor (não altere depois de usar)
  label: "Minha Marca",            // nome exibido
  defaults: { httpPort: 80, rtspPort: 554, onvifPort: 8000, username: "admin" },
  capabilities: { onvif: true, ptz: false, audio: true, motionEvents: true, multiProfile: true },
  streamCandidates: [
    // Em ordem de probabilidade. `sub` é opcional.
    { main: "/Streaming/Channels/101", sub: "/Streaming/Channels/102", label: "Canal 1" },
    { main: "/live/main", sub: "/live/sub", label: "live" },
  ],
  onvifPorts: [8000, 80],          // portas testadas se a configurada não responder
  notes: "Habilite o RTSP em Configuração › Rede › Avançado. O usuário precisa da permissão 'Visualização remota'.",
};
```

Regras:

- Caminhos começam com `/` e **não** contêm usuário/senha.
- Coloque primeiro os caminhos mais comuns: a detecção testa no máximo 8 e para na primeira falha de autenticação.
- `capabilities.onvif = true` faz a detecção perguntar as URLs à câmera antes de testar os caminhos.

## 2. Registre o driver

`apps/server/src/modules/drivers/registry.ts`:

```ts
import { minhaMarcaDriver } from "./minha-marca.js";

[genericRtspDriver, onvifDriver, yooseeDriver, gsee5Driver, icam365Driver, v360proDriver, minhaMarcaDriver].forEach(registerDriver);
```

O driver aparece automaticamente na lista de marcas da interface (`GET /api/cameras/drivers`).

## 3. Teste

- Adicione o id ao teste `every driver has notes and valid candidate paths`/`registers the required vendors` em `apps/server/test/domain.test.ts` se for uma marca obrigatória.
- Rode `npm test -w apps/server`.
- Cadastre uma câmera real e use **Detectar stream** e **Testar conexão**.
- Para testar sem a câmera, adicione um caminho equivalente ao simulador (`deploy/camera-simulator/mediamtx.yml`).

## 4. Recursos além do RTSP/ONVIF

Quando o fabricante tem API própria (eventos HTTP, PTZ via CGI), o ponto de extensão é:

| Necessidade | Onde implementar |
|---|---|
| Eventos de movimento próprios | Novo *runner* em `apps/server/src/worker/motion.ts` (veja `startOnvifRunner`) e um valor em `motion_source` |
| PTZ por HTTP/CGI | Alternativa em `apps/server/src/modules/ptz/service.ts` escolhida pelo `camera.vendor` |
| URL com token dinâmico | Resolver a URL em `apps/server/src/modules/streaming/reconcile.ts` (`desiredPaths`) |

Mantenha segredos apenas descriptografados em memória e nunca registre URLs com credenciais em log (use `redactUrl`).

## Protocolos proprietários P2P

Não há suporte a protocolos de nuvem proprietários (ex.: apps que só transmitem via servidor do fabricante). Integrar esses dispositivos exigiria engenharia reversa, com riscos legais, de segurança e de quebra a cada atualização de firmware. Prefira modelos com RTSP/ONVIF.
