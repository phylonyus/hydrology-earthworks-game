import { Game } from "./game";

const game = new Game(document.getElementById("view") as HTMLCanvasElement);
// Expose for scripted screenshots and console tinkering during development.
if (import.meta.env.DEV) (window as unknown as { game: Game }).game = game;
