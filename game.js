const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const TILE = 40;

// --- Input ---
const keys = {};
window.addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
  if (e.code === 'Space' && !e.repeat) startJump();
  if (e.code === 'KeyR' && gameOver) restart();
  if (e.code === 'Enter' && !started) {
    if (showLogo) showLogo = false; // logo -> how to play
    else started = true;            // how to play -> game
  }
});
window.addEventListener('keyup', e => { keys[e.code] = false; });

// --- Entities ---
const player = {
  x: canvas.width / 2,
  y: canvas.height / 2,
  size: 28,
  speed: 220, // pixels per second
  color: '#3b82f6',
  facing: { x: 0, y: 1 }, // last movement direction (starts facing down)
  jump: null,             // active jump: { dx, dy, remaining }
};

const JUMP_DISTANCE = player.size * 2; // two block widths
const JUMP_DURATION = 0.12;            // seconds

const JUMP_MARKER_LIFETIME = 0.5; // seconds the block left behind stays
const jumpMarkers = [];

function startJump() {
  if (player.jump || gameOver || !started) return;
  jumpMarkers.push({ x: player.x, y: player.y, age: 0 });
  player.jump = { dx: player.facing.x, dy: player.facing.y, remaining: JUMP_DISTANCE };
}

// --- Sprint trail ---
const TRAIL_LIFETIME = 0.35;  // seconds for a ghost block to fade out
const TRAIL_INTERVAL = 0.03;  // seconds between ghost blocks
const trail = [];
let trailTimer = 0;

// --- Projectiles ---
const projectiles = [];
const PROJECTILE_SIZE = 10;
const PROJECTILE_SPEED = 500; // pixels per second

const SHOOT_COOLDOWN = 0.25; // seconds between shots while an arrow key is held
let shootTimer = 0;

function shoot(dirX, dirY) {
  projectiles.push({
    x: player.x,
    y: player.y,
    vx: dirX * PROJECTILE_SPEED,
    vy: dirY * PROJECTILE_SPEED,
  });
}

// --- Enemies ---
const MAX_ENEMIES = 100;
const ENEMY_SPAWN_INTERVAL = 2; // seconds between spawns
let spawnTimer = ENEMY_SPAWN_INTERVAL;
const ENEMY_SIZE = 28;
const ENEMY_CONTACT_DAMAGE = 1;
const ENEMY_SPEED = 80;
const ENEMY_PROJECTILE_SPEED = 300;
const AIM_ERROR = 0.5; // max aim error in radians (~29 degrees each side)
const ENEMY_SPRINT_PERIOD = 3;     // seconds between sprint starts
const ENEMY_SPRINT_DURATION = 1;   // seconds each sprint lasts
const ENEMY_SPRINT_MULT = 2;       // +100% speed while sprinting
const enemyTrail = [];
const enemyProjectiles = [];

// --- Game state ---
const MAX_HP = 5;
const HEALTH_SIZE = 20;
const HEALTH_SPAWN_INTERVAL = 10; // seconds
const HEALTH_AMOUNT = 2;
const ORANGE_SIZE = 56;            // double the red enemies' 28px
const ORANGE_SPAWN_INTERVAL = 5;   // seconds
const ORANGE_FIRST_SPAWN = 4;      // seconds until the first block appears
const ORANGE_DAMAGE = 2;
const MAX_ORANGE = 10;
const orangeBlocks = [];
let jumpedThisFrame = false;
const ORANGE_SPEEDUP = 2;          // seconds sooner the next spawn comes if the last block is uncleared
const ORANGE_JUMP_REWARD = 1;      // seconds cut from the spawn timer when you jump into one
let lastOrange = null; // the most recently spawned orange block
let orangeTimer = ORANGE_FIRST_SPAWN;
const healthPickups = [];
let healthTimer = HEALTH_SPAWN_INTERVAL;
const INVULN_TIME = 0.8; // seconds of invulnerability after being hit
let hp = MAX_HP;
let score = 0;
let invuln = 0;
let gameOver = false;
let showLogo = true;  // logo screen comes first, then the how-to-play screen
let started = false;  // stays false until Enter is pressed on the how-to-play screen

function restart() {
  hp = MAX_HP;
  score = 0;
  invuln = 0;
  gameOver = false;
  player.x = canvas.width / 2;
  player.y = canvas.height / 2;
  player.jump = null;
  projectiles.length = 0;
  trail.length = 0;
  jumpMarkers.length = 0;
  hitBlocks.length = 0;
  enemyTrail.length = 0;
  enemyProjectiles.length = 0;
  spawnTimer = ENEMY_SPAWN_INTERVAL;
  healthTimer = HEALTH_SPAWN_INTERVAL;
  healthPickups.length = 0;
  orangeBlocks.length = 0;
  lastOrange = null;
  orangeTimer = ORANGE_FIRST_SPAWN;
  enemies.length = 0;
  enemies.push(makeEnemy());
}

// Pink blocks scattered around the player when hit (decorative, temporary)
const HIT_BLOCK_COUNT = 8;
const HIT_BLOCK_SPREAD = 50;    // max distance from the player, in pixels
const HIT_BLOCK_LIFETIME = 1;   // seconds before they vanish
const hitBlocks = [];

function spawnHitBlocks(color = '#f472b6') {
  for (let i = 0; i < HIT_BLOCK_COUNT; i++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = player.size / 2 + Math.random() * HIT_BLOCK_SPREAD;
    hitBlocks.push({
      x: player.x + Math.cos(angle) * dist,
      y: player.y + Math.sin(angle) * dist,
      size: 8 + Math.random() * 10,
      color,
      age: 0,
    });
  }
}

function overlaps(ax, ay, asize, bx, by, bsize) {
  const d = (asize + bsize) / 2;
  return Math.abs(ax - bx) < d && Math.abs(ay - by) < d;
}

function handleCollisions() {
  // Player shots destroy enemies
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    for (let j = enemies.length - 1; j >= 0; j--) {
      const e = enemies[j];
      if (overlaps(p.x, p.y, PROJECTILE_SIZE, e.x, e.y, ENEMY_SIZE)) {
        projectiles.splice(i, 1);
        enemies.splice(j, 1);
        score++;
        break;
      }
    }
  }

  // Health pickups heal the player (capped at MAX_HP)
  for (let i = healthPickups.length - 1; i >= 0; i--) {
    const h = healthPickups[i];
    if (overlaps(h.x, h.y, HEALTH_SIZE, player.x, player.y, player.size)) {
      healthPickups.splice(i, 1);
      hp = Math.min(MAX_HP, hp + HEALTH_AMOUNT);
      spawnHitBlocks('#86efac');
    }
  }

  // Orange blocks: jumping into one destroys it harmlessly; otherwise it deals
  // damage on contact (unless invulnerable) and then disappears
  for (let i = orangeBlocks.length - 1; i >= 0; i--) {
    const o = orangeBlocks[i];
    if (!overlaps(o.x, o.y, ORANGE_SIZE, player.x, player.y, player.size)) continue;
    if (jumpedThisFrame) {
      orangeBlocks.splice(i, 1);
      orangeTimer = Math.max(0, orangeTimer - ORANGE_JUMP_REWARD); // next spawn comes sooner
    } else if (invuln <= 0) {
      orangeBlocks.splice(i, 1);
      hp -= ORANGE_DAMAGE;
      invuln = INVULN_TIME;
      spawnHitBlocks();
      if (hp <= 0) gameOver = true;
      break;
    }
  }

  // Touching a red enemy deals ENEMY_CONTACT_DAMAGE (the enemy stays; invulnerability
  // frames stop it from hitting every frame)
  if (invuln <= 0) {
    for (const e of enemies) {
      if (overlaps(e.x, e.y, ENEMY_SIZE, player.x, player.y, player.size)) {
        hp -= ENEMY_CONTACT_DAMAGE;
        invuln = INVULN_TIME;
        spawnHitBlocks();
        if (hp <= 0) gameOver = true;
        break;
      }
    }
  }

  // Enemy shots damage the player (brief invulnerability after a hit)
  if (invuln <= 0) {
    for (let i = enemyProjectiles.length - 1; i >= 0; i--) {
      const p = enemyProjectiles[i];
      if (overlaps(p.x, p.y, PROJECTILE_SIZE, player.x, player.y, player.size)) {
        enemyProjectiles.splice(i, 1);
        hp--;
        invuln = INVULN_TIME;
        spawnHitBlocks();
        if (hp <= 0) gameOver = true;
        break;
      }
    }
  }
}

function randomDirection() {
  const angle = Math.random() * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

function makeEnemy() {
  const half = ENEMY_SIZE / 2;
  let x, y;
  // Spawn at least 200px away from the player
  do {
    x = half + Math.random() * (canvas.width - ENEMY_SIZE);
    y = half + Math.random() * (canvas.height - ENEMY_SIZE);
  } while (Math.hypot(x - player.x, y - player.y) < 200);
  return {
    x, y,
    dir: randomDirection(),
    sprintClock: Math.random() * ENEMY_SPRINT_PERIOD, // staggered so they don't all sprint together
    trailTimer: 0,
    turnTimer: 1 + Math.random() * 2,   // seconds until next direction change
    shootTimer: 1 + Math.random() * 2,  // seconds until next shot
  };
}

const enemies = [makeEnemy()];

function updateEnemies(dt) {
  const half = ENEMY_SIZE / 2;
  for (const e of enemies) {
    e.turnTimer -= dt;
    if (e.turnTimer <= 0) {
      e.dir = randomDirection();
      e.turnTimer = 1 + Math.random() * 2;
    }

    // Sprint for ENEMY_SPRINT_DURATION seconds out of every ENEMY_SPRINT_PERIOD
    e.sprintClock += dt;
    const sprinting = e.sprintClock % ENEMY_SPRINT_PERIOD < ENEMY_SPRINT_DURATION;
    e.sprinting = sprinting;

    const speed = ENEMY_SPEED * (sprinting ? ENEMY_SPRINT_MULT : 1);
    e.x += e.dir.x * speed * dt;
    e.y += e.dir.y * speed * dt;

    // Fading ghost blocks while sprinting
    e.trailTimer -= dt;
    if (sprinting && e.trailTimer <= 0) {
      enemyTrail.push({ x: e.x, y: e.y, age: 0 });
      e.trailTimer = TRAIL_INTERVAL;
    }

    // Bounce off the canvas edges
    if (e.x < half || e.x > canvas.width - half) {
      e.dir.x *= -1;
      e.x = Math.min(canvas.width - half, Math.max(half, e.x));
    }
    if (e.y < half || e.y > canvas.height - half) {
      e.dir.y *= -1;
      e.y = Math.min(canvas.height - half, Math.max(half, e.y));
    }

    // Aim at the player, but with a random error so shots often miss
    e.shootTimer -= dt;
    // (enemies can't shoot while sprinting, like the player)
    if (e.shootTimer <= 0 && !sprinting) {
      const angle = Math.atan2(player.y - e.y, player.x - e.x) + (Math.random() * 2 - 1) * AIM_ERROR;
      enemyProjectiles.push({
        x: e.x,
        y: e.y,
        vx: Math.cos(angle) * ENEMY_PROJECTILE_SPEED,
        vy: Math.sin(angle) * ENEMY_PROJECTILE_SPEED,
      });
      e.shootTimer = 1.5 + Math.random() * 2;
    }
  }
}

// --- Update ---
function moveProjectiles(list, dt) {
  const r = PROJECTILE_SIZE / 2;
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.x < -r || p.x > canvas.width + r || p.y < -r || p.y > canvas.height + r) {
      list.splice(i, 1);
    }
  }
}

function update(dt) {
  if (gameOver || !started) return;
  invuln = Math.max(0, invuln - dt);
  jumpedThisFrame = !!player.jump; // still counts on the dash's final frame

  let dx = 0, dy = 0;
  if (keys.KeyA) dx -= 1;
  if (keys.KeyD) dx += 1;
  if (keys.KeyW) dy -= 1;
  if (keys.KeyS) dy += 1;

  // Arrow keys shoot in their direction (hold to keep firing)
  let sx = 0, sy = 0;
  if (keys.ArrowLeft) sx -= 1;
  if (keys.ArrowRight) sx += 1;
  if (keys.ArrowUp) sy -= 1;
  if (keys.ArrowDown) sy += 1;
  shootTimer = Math.max(0, shootTimer - dt);
  const sprinting = keys.ShiftLeft || keys.ShiftRight;
  if ((sx || sy) && shootTimer <= 0 && !sprinting) {
    const len = Math.hypot(sx, sy);
    shoot(sx / len, sy / len);
    shootTimer = SHOOT_COOLDOWN;
  }

  // Normalize so diagonal movement isn't faster
  if (dx && dy) { dx *= Math.SQRT1_2; dy *= Math.SQRT1_2; }

  if (dx || dy) player.facing = { x: dx, y: dy };

  // Jump: quick burst forward in the facing direction
  let jx = 0, jy = 0;
  if (player.jump) {
    const step = Math.min(player.jump.remaining, (JUMP_DISTANCE / JUMP_DURATION) * dt);
    jx = player.jump.dx * step;
    jy = player.jump.dy * step;
    player.jump.remaining -= step;
    if (player.jump.remaining <= 0) player.jump = null;
  }

  // Holding Shift gives a 50% speed boost (but disables shooting, see above)
  const speed = player.speed * (sprinting ? 1.5 : 1);

  const half = player.size / 2;
  player.x = Math.min(canvas.width - half, Math.max(half, player.x + dx * speed * dt + jx));
  player.y = Math.min(canvas.height - half, Math.max(half, player.y + dy * speed * dt + jy));

  for (let i = hitBlocks.length - 1; i >= 0; i--) {
    hitBlocks[i].age += dt;
    if (hitBlocks[i].age >= HIT_BLOCK_LIFETIME) hitBlocks.splice(i, 1);
  }

  for (let i = jumpMarkers.length - 1; i >= 0; i--) {
    jumpMarkers[i].age += dt;
    if (jumpMarkers[i].age >= JUMP_MARKER_LIFETIME) jumpMarkers.splice(i, 1);
  }

  // Sprint trail: drop a ghost block while sprinting and moving, fade old ones
  trailTimer -= dt;
  if (sprinting && (dx || dy) && trailTimer <= 0) {
    trail.push({ x: player.x, y: player.y, age: 0 });
    trailTimer = TRAIL_INTERVAL;
  }
  for (let i = trail.length - 1; i >= 0; i--) {
    trail[i].age += dt;
    if (trail[i].age >= TRAIL_LIFETIME) trail.splice(i, 1);
  }

  // Move projectiles and remove those that leave the canvas
  moveProjectiles(projectiles, dt);
  updateEnemies(dt);
  for (let i = enemyTrail.length - 1; i >= 0; i--) {
    enemyTrail[i].age += dt;
    if (enemyTrail[i].age >= TRAIL_LIFETIME) enemyTrail.splice(i, 1);
  }
  moveProjectiles(enemyProjectiles, dt);

  // Spawn a new enemy every ENEMY_SPAWN_INTERVAL seconds, up to MAX_ENEMIES alive
  spawnTimer -= dt;
  if (spawnTimer <= 0) {
    spawnTimer = ENEMY_SPAWN_INTERVAL;
    if (enemies.length < MAX_ENEMIES) enemies.push(makeEnemy());
  }

  // Spawn an orange block at a random spot (at least 150px from the player)
  orangeTimer -= dt;
  if (orangeTimer <= 0) {
    // Only the most recently spawned block matters: if it's still on the field,
    // the next spawn comes ORANGE_SPEEDUP seconds sooner (not cumulative)
    const uncleared = lastOrange && orangeBlocks.includes(lastOrange);
    orangeTimer = uncleared ? ORANGE_SPAWN_INTERVAL - ORANGE_SPEEDUP : ORANGE_SPAWN_INTERVAL;
    if (orangeBlocks.length < MAX_ORANGE) {
      let x, y;
      do {
        x = ORANGE_SIZE / 2 + Math.random() * (canvas.width - ORANGE_SIZE);
        y = ORANGE_SIZE / 2 + Math.random() * (canvas.height - ORANGE_SIZE);
      } while (Math.hypot(x - player.x, y - player.y) < 150);
      lastOrange = { x, y };
      orangeBlocks.push(lastOrange);
    }
  }

  // Spawn a health pickup at a random spot every HEALTH_SPAWN_INTERVAL seconds
  healthTimer -= dt;
  if (healthTimer <= 0) {
    healthTimer = HEALTH_SPAWN_INTERVAL;
    const margin = HEALTH_SIZE / 2;
    healthPickups.push({
      x: margin + Math.random() * (canvas.width - HEALTH_SIZE),
      y: margin + Math.random() * (canvas.height - HEALTH_SIZE),
    });
  }

  handleCollisions();
}

// --- Draw ---
function drawGrid() {
  ctx.strokeStyle = 'rgba(0,0,0,0.2)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= canvas.width; x += TILE) {
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, canvas.height); ctx.stroke();
  }
  for (let y = 0; y <= canvas.height; y += TILE) {
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(canvas.width, y + 0.5); ctx.stroke();
  }
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawGrid();
  ctx.fillStyle = '#f97316';
  for (const o of orangeBlocks) {
    ctx.fillRect(o.x - ORANGE_SIZE / 2, o.y - ORANGE_SIZE / 2, ORANGE_SIZE, ORANGE_SIZE);
  }

  ctx.fillStyle = '#86efac';
  for (const h of healthPickups) {
    ctx.fillRect(h.x - HEALTH_SIZE / 2, h.y - HEALTH_SIZE / 2, HEALTH_SIZE, HEALTH_SIZE);
  }

  // Fading ghost blocks behind the player
  ctx.fillStyle = '#f2c14e';
  for (const t of trail) {
    ctx.globalAlpha = 0.5 * (1 - t.age / TRAIL_LIFETIME);
    ctx.fillRect(t.x - player.size / 2, t.y - player.size / 2, player.size, player.size);
  }
  ctx.globalAlpha = 1;

  // Block left behind where the player jumped from
  ctx.fillStyle = player.color;
  for (const m of jumpMarkers) {
    ctx.fillRect(m.x - player.size / 2, m.y - player.size / 2, player.size, player.size);
  }

  // Pink blocks scattered by a hit, fading out
  for (const b of hitBlocks) {
    ctx.fillStyle = b.color;
    ctx.globalAlpha = 1 - b.age / HIT_BLOCK_LIFETIME;
    ctx.fillRect(b.x - b.size / 2, b.y - b.size / 2, b.size, b.size);
  }
  ctx.globalAlpha = 1;

  // Blink while invulnerable after a hit
  if (invuln <= 0 || Math.floor(invuln * 12) % 2 === 0) {
    // Light blue while jumping / holding Space, yellow while sprinting
    ctx.fillStyle = (player.jump || keys.Space) ? '#93c5fd'
      : (keys.ShiftLeft || keys.ShiftRight) ? '#f2c14e'
      : player.color;
    ctx.fillRect(player.x - player.size / 2, player.y - player.size / 2, player.size, player.size);
  }

  ctx.fillStyle = '#93c5fd';
  for (const p of projectiles) {
    ctx.fillRect(p.x - PROJECTILE_SIZE / 2, p.y - PROJECTILE_SIZE / 2, PROJECTILE_SIZE, PROJECTILE_SIZE);
  }

  ctx.fillStyle = '#dc2626';
  for (const t of enemyTrail) {
    ctx.globalAlpha = 0.5 * (1 - t.age / TRAIL_LIFETIME);
    ctx.fillRect(t.x - ENEMY_SIZE / 2, t.y - ENEMY_SIZE / 2, ENEMY_SIZE, ENEMY_SIZE);
  }
  ctx.globalAlpha = 1;
  for (const e of enemies) {
    ctx.fillRect(e.x - ENEMY_SIZE / 2, e.y - ENEMY_SIZE / 2, ENEMY_SIZE, ENEMY_SIZE);
  }

  ctx.fillStyle = '#f87171';
  for (const p of enemyProjectiles) {
    ctx.fillRect(p.x - PROJECTILE_SIZE / 2, p.y - PROJECTILE_SIZE / 2, PROJECTILE_SIZE, PROJECTILE_SIZE);
  }

  // HUD
  ctx.fillStyle = '#fff';
  ctx.font = '16px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`HP: ${hp}/${MAX_HP}   Score: ${score}`, 10, 10);

  if (gameOver) {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '48px sans-serif';
    ctx.fillText('Game Over', canvas.width / 2, canvas.height / 2 - 20);
    ctx.font = '20px sans-serif';
    ctx.fillText(`Score: ${score} — press R to restart`, canvas.width / 2, canvas.height / 2 + 30);
  }

  if (!started) {
    if (showLogo) drawLogo();
    else drawIntro();
  }
}

// --- Logo screen ---
// 5-wide pixel font: 8 rows (2 for ascenders, 5 x-height, 1 for descenders)
const LOGO_GLYPHS = {
  s: ['.....', '.....', '.####', '#....', '.###.', '....#', '####.', '.....'],
  i: ['..#..', '.....', '.##..', '..#..', '..#..', '..#..', '.###.', '.....'],
  m: ['.....', '.....', '##.#.', '#.#.#', '#.#.#', '#.#.#', '#.#.#', '.....'],
  p: ['.....', '.....', '####.', '#...#', '#...#', '#...#', '####.', '#....'],
  l: ['.##..', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.', '.....'],
};
const LOGO_COLORS = ['#3b82f6', '#f2c14e', '#dc2626', '#f97316', '#86efac'];

function drawLogo() {
  ctx.fillStyle = '#0b0b10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const word = 'simpl';
  const cell = 14;
  const letterW = 5 * cell, gap = cell;
  const totalW = word.length * letterW + (word.length - 1) * gap;
  const x0 = Math.round((canvas.width - totalW) / 2);
  const y0 = 170;

  // Two passes: blocky drop shadow first, then the coloured letters
  for (const pass of ['shadow', 'color']) {
    for (let li = 0; li < word.length; li++) {
      const glyph = LOGO_GLYPHS[word[li]];
      const ox = x0 + li * (letterW + gap);
      ctx.fillStyle = pass === 'shadow' ? 'rgba(255,255,255,0.12)' : LOGO_COLORS[li % LOGO_COLORS.length];
      const off = pass === 'shadow' ? cell / 2 : 0;
      for (let r = 0; r < glyph.length; r++) {
        for (let c = 0; c < glyph[r].length; c++) {
          if (glyph[r][c] === '#') ctx.fillRect(ox + c * cell + off, y0 + r * cell + off, cell, cell);
        }
      }
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#888';
  ctx.font = '16px monospace';
  ctx.fillText('a tiny top-down block shooter', canvas.width / 2, y0 + 8 * cell + 50);

  // Blinking prompt
  if (Math.floor(performance.now() / 500) % 2 === 0) {
    ctx.fillStyle = '#f2c14e';
    ctx.font = 'bold 22px monospace';
    ctx.fillText('Press Enter', canvas.width / 2, canvas.height - 70);
  }
}

// --- Intro screen ---
function drawIntro() {
  ctx.fillStyle = 'rgba(0,0,0,0.88)';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 34px sans-serif';
  ctx.fillText('How to play', canvas.width / 2, 55);

  ctx.font = '16px sans-serif';
  ctx.fillStyle = '#ccc';
  ctx.fillText('Move: WASD   ·   Shoot: arrow keys   ·   Jump: Space   ·   Sprint: Shift (no shooting)',
    canvas.width / 2, 100);

  const sections = [
    { color: '#dc2626', title: 'Red blocks — kill them!',
      lines: ['They keep spawning, shooting at you and sprinting.',
              'Shoot them down or they will accumulate and overwhelm you.'] },
    { color: '#f97316', title: 'Orange blocks — jump through them!',
      lines: ['Touching one costs 2 HP. Jump (Space) into it to destroy it safely.',
              'If you leave the newest one alone, the next one spawns sooner.'] },
    { color: '#86efac', title: 'Green blocks — health',
      lines: ['They spawn over time and restore 2 HP when you touch them.',
              'Your HP can never go above 5.'] },
  ];

  let y = 165;
  for (const s of sections) {
    ctx.fillStyle = s.color;
    ctx.fillRect(110, y - 12, 24, 24);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(s.title, 155, y);
    ctx.font = '16px sans-serif';
    ctx.fillStyle = '#ccc';
    s.lines.forEach((line, i) => ctx.fillText(line, 155, y + 30 + i * 22));
    y += 125;
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = '#f2c14e';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('Press Enter to start', canvas.width / 2, canvas.height - 35);
}

// --- Loop ---
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  update(dt);
  draw();
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
