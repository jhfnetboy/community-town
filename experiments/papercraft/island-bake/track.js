// Verification aid only (verify.mjs reads these lines from the browser console): reports where the player is.
// Loaded through the map's "script" property when make-map.mjs is run with --script track.js. Not needed for the map.
WA.onInit().then(() => {
  WA.player.onPlayerMove((e) => console.log('PAPERBAKE_POS ' + JSON.stringify({ x: e.x, y: e.y, moving: e.moving, direction: e.direction })));
  WA.player.getPosition().then((p) => console.log('PAPERBAKE_POS ' + JSON.stringify({ x: p.x, y: p.y, moving: false })));
});
