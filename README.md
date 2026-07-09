# Arena Breaker 3D

Browser-based 3D fighting arena with destructible props, dramatic K.O. ragdolls, slow motion finish moments, and a lightweight online lobby for two-player battles.

The project originally started as an experiment made in Grok 4.5, then grew into a small Three.js fighting prototype with networking and deployment support.

## Features

- Local fight against AI.
- Online lobby: create a battle, see open battles, join and fight another player.
- Host-authoritative simulation over WebSocket.
- Destructible arena props, hit sparks, camera shake, ragdoll K.O. sequence.
- Slow motion on defeat for a more cinematic final hit.
- Production-aware Node server: Vite middleware in development, static `dist` serving in production.

## Controls

- `A/D` or arrow left/right: move left and right
- `W/S`: move in depth
- `Space` or arrow up: jump
- `J`: punch
- `K`: kick
- `L`: block
- `U`: special
- `I`: smash

## Development

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.

## Production

```bash
npm ci
npm run build
npm start
```

The app listens on `PORT` if it is set, otherwise `5173`.
