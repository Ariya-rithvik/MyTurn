import { createTransport } from './transport/index.js';

export function App() {
  const transport = createTransport();
  return (
    <main>
      <h1>MyTurn</h1>
      <p>Transport mode: {transport.mode}</p>
    </main>
  );
}
