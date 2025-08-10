(() => {
  const canvas = document.getElementById('game');
  const context = canvas.getContext('2d');
  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');
  const streakEl = document.getElementById('streak');
  const startBtn = document.getElementById('startBtn');
  const restartBtn = document.getElementById('restartBtn');
  const touchToggle = document.getElementById('touchToggle');

  /** @type {number} */
  let animationHandle = 0;
  /** @type {boolean} */
  let isRunning = false;
  /** @type {boolean} */
  let isGameOver = false;
  /** @type {boolean} */
  let isPaused = false;
  /** @type {number} */
  let score = 0;
  /** @type {number} */
  let best = Number(localStorage.getItem('block-dodge-best') || '0');
  bestEl.textContent = String(best);

  const world = {
    width: canvas.width,
    height: canvas.height,
  };

  const player = {
    x: world.width / 2,
    y: world.height - 80,
    width: 48,
    height: 48,
    speed: 340, // px per second
    dx: 0,
    color: '#7dd3fc',
    outline: 'rgba(255,255,255,0.6)'
  };

  /** @typedef {{x:number,y:number,width:number,height:number,vy:number,color:string}} Obstacle */
  /** @type {Obstacle[]} */
  let obstacles = [];

  let lastSpawnTimeMs = 0;
  let spawnIntervalMs = 950; // decreases over time
  const minSpawnIntervalMs = 320;
  let lastTimestampMs = 0;

  // Risk path state
  /** @type {null | {x:number,width:number,endAtMs:number,bonusPerSec:number,corridorX1:number,corridorX2:number}} */
  let riskPath = null;
  let nextRiskSpawnAtMs = 6000 + Math.random() * 2000;
  const riskPathDurationMs = 5200;

  // Risk streak state
  let riskStreakLevelActive = 1; // resets on zone exit/end
  let riskStreakLevelDisplay = 1; // persists after zone ends
  let riskStreakAccumSec = 0;
  const riskStreakLevelMax = 5;
  const riskStreakStepSec = 1.2; // time inside zone to gain next level

  function updateStreakUI() {
    if (streakEl) {
      streakEl.textContent = `x${riskStreakLevelDisplay}`;
    }
  }

  const keys = new Set();
  // initialize HUD streak on load
  updateStreakUI();

  function resetGame() {
    obstacles = [];
    score = 0;
    lastSpawnTimeMs = 0;
    spawnIntervalMs = 950;
    isGameOver = false;
    isPaused = false;
    player.x = world.width / 2;
    player.dx = 0;
    updateScore(0);
    riskStreakLevelActive = 1;
    riskStreakLevelDisplay = 1;
    riskStreakAccumSec = 0;
    updateStreakUI();
  }

  function updateScore(delta) {
    score += delta;
    scoreEl.textContent = String(Math.floor(score));
    if (score > best) {
      best = Math.floor(score);
      bestEl.textContent = String(best);
      localStorage.setItem('block-dodge-best', String(best));
    }
  }

  function spawnObstacle() {
    const laneCount = 6;
    const laneWidth = world.width / laneCount;
    let laneIndex = Math.floor(Math.random() * laneCount);

    // If a risk path is active, bias spawns into that lane span ~60% of the time
    if (riskPath && Math.random() < 0.6) {
      const minLane = Math.max(0, Math.min(laneCount - 1, Math.floor(riskPath.x / laneWidth)));
      const maxLane = Math.max(0, Math.min(laneCount - 1, Math.floor((riskPath.x + riskPath.width - 1) / laneWidth)));
      laneIndex = minLane + Math.floor(Math.random() * (maxLane - minLane + 1));
    }
    // Make obstacles inside risk zone narrower and avoid the central corridor
    let width = Math.max(26, Math.floor(Math.random() * (laneWidth - 18)));
    let x = laneIndex * laneWidth + (laneWidth - width) / 2;
    if (riskPath) {
      const inZoneX1 = laneIndex * laneWidth;
      const inZoneX2 = inZoneX1 + laneWidth;
      const zoneX1 = riskPath.x;
      const zoneX2 = riskPath.x + riskPath.width;
      const overlapsZone = inZoneX2 > zoneX1 && inZoneX1 < zoneX2;
      if (overlapsZone) {
        // narrower obstacles
        width = Math.max(22, Math.floor(laneWidth * 0.5 * Math.random() + laneWidth * 0.18));
        // try to place away from corridor
        const leftAreaX1 = Math.max(zoneX1, inZoneX1);
        const leftAreaX2 = Math.min(riskPath.corridorX1 - 6, inZoneX2);
        const rightAreaX1 = Math.max(riskPath.corridorX2 + 6, inZoneX1);
        const rightAreaX2 = Math.min(zoneX2, inZoneX2);
        const leftSpace = Math.max(0, leftAreaX2 - leftAreaX1);
        const rightSpace = Math.max(0, rightAreaX2 - rightAreaX1);
        if (leftSpace >= width || rightSpace >= width) {
          const chooseLeft = leftSpace >= width && rightSpace >= width ? Math.random() < 0.5 : leftSpace >= width;
          if (chooseLeft) {
            const maxOffset = Math.max(0, leftSpace - width);
            x = leftAreaX1 + Math.random() * maxOffset;
          } else {
            const maxOffset = Math.max(0, rightSpace - width);
            x = rightAreaX1 + Math.random() * maxOffset;
          }
        }
      }
    }
    const height = Math.floor(24 + Math.random() * 26);
    /** @type {Obstacle} */
    const obstacle = {
      x,
      y: -height,
      width,
      height,
      vy: 160 + Math.random() * 180 + Math.min(260, score * 0.9),
      color: '#f87171',
    };
    obstacles.push(obstacle);
  }

  function update(dt) {
    if (!isRunning || isPaused || isGameOver) return;

    // Risk path lifecycle
    if (!riskPath && lastTimestampMs >= nextRiskSpawnAtMs) {
      const laneCount = 6;
      const laneWidth = world.width / laneCount;
      const span = Math.random() < 0.85 ? 2 : 1; // usually two lanes for room to dodge
      const maxStartLane = laneCount - span;
      let preferred = 1 + Math.floor(Math.random() * (laneCount - 2));
      const startLane = Math.max(0, Math.min(maxStartLane, preferred));
      const totalSpanWidth = laneWidth * span;
      const pathWidth = Math.floor(totalSpanWidth * 0.92);
      const x = startLane * laneWidth + (totalSpanWidth - pathWidth) / 2;
      // Ensure a safe corridor in the center of the risk path
      const corridorWidth = Math.min(Math.max(1.6 * player.width, 80), Math.max(60, pathWidth * 0.42));
      const corridorX1 = x + (pathWidth - corridorWidth) / 2;
      const corridorX2 = corridorX1 + corridorWidth;
      riskPath = {
        x,
        width: pathWidth,
        endAtMs: lastTimestampMs + riskPathDurationMs,
        bonusPerSec: 12,
        corridorX1,
        corridorX2,
      };
      // entering a zone: reset active, keep display as best-so-far
      riskStreakLevelActive = 1;
      riskStreakAccumSec = 0;
    } else if (riskPath && lastTimestampMs >= riskPath.endAtMs) {
      riskPath = null;
      nextRiskSpawnAtMs = lastTimestampMs + 5000 + Math.random() * 5000;
      // zone ended: keep display, reset active
      riskStreakLevelActive = 1;
      riskStreakAccumSec = 0;
    }

    // Player input
    const left = keys.has('ArrowLeft') || keys.has('a');
    const right = keys.has('ArrowRight') || keys.has('d');
    let dir = 0;
    if (left && !right) dir = -1;
    if (right && !left) dir = 1;
    player.dx = dir * player.speed;
    player.x += player.dx * dt;
    player.x = Math.max(player.width / 2, Math.min(world.width - player.width / 2, player.x));

    // Spawn
    const effectiveInterval = spawnIntervalMs * (riskPath ? 0.68 : 1);
    if (lastTimestampMs - lastSpawnTimeMs >= effectiveInterval) {
      spawnObstacle();
      lastSpawnTimeMs = lastTimestampMs;
      spawnIntervalMs = Math.max(minSpawnIntervalMs, spawnIntervalMs * 0.985);
    }

    // Move obstacles
    for (const o of obstacles) {
      o.y += o.vy * dt;
    }

    // Remove off-screen
    obstacles = obstacles.filter((o) => o.y <= world.height + 50);

    // Score increases with time survived; extra while inside risk path with streak
    let scoreGain = dt * 6;
    let insideRisk = false;
    if (riskPath) {
      const rx1 = riskPath.x;
      const rx2 = riskPath.x + riskPath.width;
      const px = player.x; // use center for stricter requirement
      insideRisk = px >= rx1 && px <= rx2;
      if (insideRisk) {
        // apply streaked bonus
        scoreGain += dt * riskPath.bonusPerSec * riskStreakLevelActive;
        // accumulate streak time and level up when thresholds crossed
        riskStreakAccumSec += dt;
        while (riskStreakAccumSec >= riskStreakStepSec && riskStreakLevelActive < riskStreakLevelMax) {
          riskStreakAccumSec -= riskStreakStepSec;
          riskStreakLevelActive += 1;
          if (riskStreakLevelActive > riskStreakLevelDisplay) {
            riskStreakLevelDisplay = riskStreakLevelActive;
            updateStreakUI();
          }
        }
      } else {
        // Left the zone early: reset both active and displayed streak immediately
        if (riskStreakLevelActive !== 1 || riskStreakAccumSec !== 0 || riskStreakLevelDisplay !== 1) {
          riskStreakLevelActive = 1;
          riskStreakLevelDisplay = 1;
          riskStreakAccumSec = 0;
          updateStreakUI();
        }
      }
    } else {
      // no risk path active -> keep best display, reset only active state
      if (riskStreakLevelActive !== 1 || riskStreakAccumSec !== 0) {
        riskStreakLevelActive = 1;
        riskStreakAccumSec = 0;
      }
    }
    updateScore(scoreGain);

    // Collision detection
    for (const o of obstacles) {
      if (rectsOverlap(player, o)) {
        gameOver();
        break;
      }
    }
  }

  function rectsOverlap(a, b) {
    const ax1 = a.x - a.width / 2;
    const ay1 = a.y - a.height / 2;
    const ax2 = a.x + a.width / 2;
    const ay2 = a.y + a.height / 2;
    const bx1 = b.x;
    const by1 = b.y;
    const bx2 = b.x + b.width;
    const by2 = b.y + b.height;
    return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
  }

  function render() {
    // Background
    context.clearRect(0, 0, world.width, world.height);
    const gradient = context.createLinearGradient(0, 0, 0, world.height);
    gradient.addColorStop(0, '#0f172a');
    gradient.addColorStop(1, '#0b1020');
    context.fillStyle = gradient;
    context.fillRect(0, 0, world.width, world.height);

    // Risk path visual
    if (riskPath) {
      context.save();
      const x = riskPath.x;
      const w = riskPath.width;
      const g = context.createLinearGradient(x, 0, x + w, 0);
      g.addColorStop(0, 'rgba(99, 102, 241, 0)');
      g.addColorStop(0.15, 'rgba(99, 102, 241, 0.25)');
      g.addColorStop(0.5, 'rgba(56, 189, 248, 0.35)');
      g.addColorStop(0.85, 'rgba(99, 102, 241, 0.25)');
      g.addColorStop(1, 'rgba(99, 102, 241, 0)');
      context.fillStyle = g;
      context.fillRect(x, 0, w, world.height);

      // edges
      context.strokeStyle = 'rgba(125, 211, 252, 0.7)';
      context.lineWidth = 1.5;
      context.setLineDash([6, 6]);
      context.beginPath();
      context.moveTo(x, 0);
      context.lineTo(x, world.height);
      context.moveTo(x + w, 0);
      context.lineTo(x + w, world.height);
      context.stroke();

      // label
      context.setLineDash([]);
      context.font = '700 14px Inter, system-ui, sans-serif';
      context.textAlign = 'center';
      context.fillStyle = 'rgba(224, 242, 254, 0.95)';
      context.fillText(`RISK ZONE STREAK x${riskStreakLevelActive}`, x + w / 2, 22);
      context.restore();
    }

    // Player shadow
    context.fillStyle = 'rgba(125, 211, 252, 0.18)';
    context.beginPath();
    context.ellipse(player.x, player.y + 18, player.width * 0.6, 8, 0, 0, Math.PI * 2);
    context.fill();

    // Player
    drawRoundedRect(player.x - player.width / 2, player.y - player.height / 2, player.width, player.height, 8, player.color);
    context.strokeStyle = player.outline;
    context.lineWidth = 1.5;
    roundRectPath(player.x - player.width / 2, player.y - player.height / 2, player.width, player.height, 8);
    context.stroke();

    // Obstacles
    for (const o of obstacles) {
      drawRoundedRect(o.x, o.y, o.width, o.height, 6, o.color);
      context.strokeStyle = 'rgba(255,255,255,0.2)';
      context.lineWidth = 1;
      roundRectPath(o.x, o.y, o.width, o.height, 6);
      context.stroke();
    }

    if (isGameOver) {
      drawOverlay('Game Over', 'Press Restart');
    } else if (isPaused) {
      drawOverlay('Paused', 'Press Space to resume');
    }
  }

  function drawOverlay(title, subtitle) {
    context.save();
    context.fillStyle = 'rgba(0,0,0,0.45)';
    context.fillRect(0, 0, world.width, world.height);
    context.fillStyle = 'white';
    context.textAlign = 'center';
    context.shadowColor = 'rgba(0,0,0,0.6)';
    context.shadowBlur = 8;
    context.font = '700 36px Inter, system-ui, sans-serif';
    context.fillText(title, world.width / 2, world.height / 2 - 10);
    context.font = '500 18px Inter, system-ui, sans-serif';
    context.fillStyle = 'rgba(255,255,255,0.85)';
    context.fillText(subtitle, world.width / 2, world.height / 2 + 22);
    context.restore();
  }

  function roundRectPath(x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    context.beginPath();
    context.moveTo(x + r, y);
    context.lineTo(x + width - r, y);
    context.quadraticCurveTo(x + width, y, x + width, y + r);
    context.lineTo(x + width, y + height - r);
    context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    context.lineTo(x + r, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - r);
    context.lineTo(x, y + r);
    context.quadraticCurveTo(x, y, x + r, y);
    context.closePath();
  }

  function drawRoundedRect(x, y, width, height, radius, fillStyle) {
    roundRectPath(x, y, width, height, radius);
    context.fillStyle = fillStyle;
    context.fill();
  }

  function loop(timestampMs) {
    const dt = lastTimestampMs ? (timestampMs - lastTimestampMs) / 1000 : 0;
    lastTimestampMs = timestampMs;
    update(dt);
    render();
    animationHandle = requestAnimationFrame(loop);
  }

  function start() {
    if (isRunning) return;
    resetGame();
    isRunning = true;
    startBtn.hidden = true;
    restartBtn.hidden = true;
    lastTimestampMs = 0;
    animationHandle = requestAnimationFrame(loop);
  }

  function restart() {
    resetGame();
    isRunning = true;
    isGameOver = false;
    restartBtn.hidden = true;
  }

  function gameOver() {
    isGameOver = true;
    isRunning = false;
    cancelAnimationFrame(animationHandle);
    restartBtn.hidden = false;
  }

  function togglePause() {
    if (isGameOver || !startBtn.hidden) return; // only when started
    isPaused = !isPaused;
  }

  // Input
  window.addEventListener('keydown', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'a', 'd', ' '].includes(e.key)) {
      e.preventDefault();
    }
    if (e.key === ' ') {
      togglePause();
      return;
    }
    keys.add(e.key);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.key);
  });

  // Touch controls (drag)
  let isDragging = false;
  let dragOffsetX = 0;
  function shouldUseTouch() {
    return touchToggle.checked;
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!shouldUseTouch()) return;
    isDragging = true;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * world.width;
    dragOffsetX = x - player.x;
  });
  window.addEventListener('pointermove', (e) => {
    if (!isDragging || !shouldUseTouch()) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * world.width;
    player.x = Math.max(player.width / 2, Math.min(world.width - player.width / 2, x - dragOffsetX));
  });
  window.addEventListener('pointerup', () => {
    isDragging = false;
  });

  // Buttons
  startBtn.addEventListener('click', start);
  restartBtn.addEventListener('click', restart);
})();


