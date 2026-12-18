// Starts the orb, and pauses it while the window is hidden so it costs nothing in the background.
import { MisoraOrb } from '/web/orb.js';

const orb = new MisoraOrb(document.getElementById('orb-canvas'));
window.misoraOrb = orb;
orb.start();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) orb.stop(); else orb.start();
});
