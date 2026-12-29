(() => {
  // Direction indices: 0 = Top, 1 = Right, 2 = Bottom, 3 = Left
  const DR = [-1, 0, 1, 0];
  const DC = [0, 1, 0, -1];
  const SIDE_NAMES = ["top", "right", "bottom", "left"];

  // Difficulty controls grid dimensions:
  // Easy = larger pipes & fewer circles; Hard = smaller pipes & more circles.
  const DIFFICULTIES = {
    easy: { size: 4, label: "Easy" },
    medium: { size: 6, label: "Medium" },
    hard: { size: 8, label: "Hard" }
  };

  const state = {
    difficulty: "easy",
    size: 4,
    grid: [],          // 2D array of tile objects
    solutionPath: [],  // Ordered [{r, c}] from top inlet to exit
    startCol: 0,       // Inlet is always on top edge (row 0)
    exitCell: null,    // { r, c }
    exitDir: 2,        // Strictly 1 (Right), 2 (Bottom), or 3 (Left)
    moves: 0,
    seconds: 0,
    timerId: null,
    started: false,
    won: false,
    soundOn: true,
    lastFilledCount: 0
  };

  // DOM References
  const boardGrid = document.getElementById("board-grid");
  const portInlet = document.getElementById("port-inlet");
  const portOutlet = document.getElementById("port-outlet");
  const filledCountEl = document.getElementById("filled-count");
  const totalCountEl = document.getElementById("total-count");
  const progressFillEl = document.getElementById("progress-fill");
  const movesCountEl = document.getElementById("moves-count");
  const timerDisplayEl = document.getElementById("timer-display");
  const statusBannerEl = document.getElementById("status-banner");
  const winModal = document.getElementById("win-modal");
  const winStatsEl = document.getElementById("win-stats");
  const btnSound = document.getElementById("btn-sound");

  // Lightweight Web Audio synthesizer (no external audio assets)
  let audioCtx = null;
  function playTone(freq, duration = 0.06, type = "sine", volume = 0.05) {
    if (!state.soundOn) return;
    try {
      if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
      gain.gain.setValueAtTime(volume, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + duration);
    } catch {
      // Ignore audio errors if blocked by browser policy
    }
  }

  function playWinChord() {
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      setTimeout(() => playTone(freq, 0.22, "triangle", 0.06), i * 75);
    });
  }

  /**
   * Generates a randomized single continuous Hamiltonian maze path
   * using Backbite MCMC. Guarantees:
   * - path[0] is on the Top edge (r === 0)
   * - path[last] is on the Left, Right, or Bottom edge (r > 0)
   * - Zero branches, every cell visited exactly once.
   */
  function generateHamiltonianPath(n) {
    const path = [];
    for (let r = 0; r < n; r++) {
      if (r % 2 === 0) {
        for (let c = 0; c < n; c++) path.push({ r, c });
      } else {
        for (let c = n - 1; c >= 0; c--) path.push({ r, c });
      }
    }

    const total = n * n;
    const indexOf = new Int32Array(total);
    for (let i = 0; i < total; i++) {
      indexOf[path[i].r * n + path[i].c] = i;
    }

    const backbiteStep = () => {
      const fromEnd = Math.random() < 0.5;
      const endIdx = fromEnd ? total - 1 : 0;
      const adjIdx = fromEnd ? total - 2 : 1;
      const endCell = path[endIdx];

      const candidates = [];
      for (let d = 0; d < 4; d++) {
        const nr = endCell.r + DR[d];
        const nc = endCell.c + DC[d];
        if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
          const idx = indexOf[nr * n + nc];
          if (idx !== adjIdx) candidates.push(idx);
        }
      }
      if (!candidates.length) return;

      const k = candidates[Math.floor(Math.random() * candidates.length)];
      let l = fromEnd ? k + 1 : 0;
      let r = fromEnd ? total - 1 : k - 1;

      while (l < r) {
        const tmp = path[l];
        path[l] = path[r];
        path[r] = tmp;
        indexOf[path[l].r * n + path[l].c] = l;
        indexOf[path[r].r * n + path[r].c] = r;
        l++;
        r--;
      }
    };

    const isValidEndpoints = () => {
      const a = path[0];
      const b = path[total - 1];
      const aTop = a.r === 0;
      const bTop = b.r === 0;
      const aExit = a.r > 0 && (a.c === 0 || a.c === n - 1 || a.r === n - 1);
      const bExit = b.r > 0 && (b.c === 0 || b.c === n - 1 || b.r === n - 1);
      return (aTop && bExit) || (bTop && aExit);
    };

    // Thorough mixing
    const mixSteps = n * n * 25;
    for (let i = 0; i < mixSteps; i++) backbiteStep();

    let guard = 0;
    while (!isValidEndpoints() && guard < 15000) {
      backbiteStep();
      guard++;
    }

    if (!isValidEndpoints()) {
      return generateHamiltonianPath(n);
    }

    if (path[0].r !== 0) {
      path.reverse();
    }

    return path;
  }

  function directionBetween(from, to) {
    const dr = to.r - from.r;
    const dc = to.c - from.c;
    if (dr === -1 && dc === 0) return 0; // Top
    if (dr === 0 && dc === 1) return 1;  // Right
    if (dr === 1 && dc === 0) return 2;  // Bottom
    return 3;                            // Left
  }

  function getActivePorts(tile) {
    const rot = ((tile.rot % 4) + 4) % 4;
    if (tile.type === "straight") {
      // Base: Top (0) & Bottom (2)
      return [rot % 2 === 0 ? 0 : 1, rot % 2 === 0 ? 2 : 3];
    }
    // Corner base: Top (0) & Right (1)
    return [rot, (rot + 1) % 4];
  }

  function isTileSolved(tile) {
    if (tile.type === "straight") {
      return (tile.rot % 2) === (tile.solvedRot % 2);
    }
    return tile.rot === tile.solvedRot;
  }

  function buildPuzzle() {
    stopTimer();
    const n = DIFFICULTIES[state.difficulty].size;
    state.size = n;
    state.moves = 0;
    state.seconds = 0;
    state.started = false;
    state.won = false;
    state.lastFilledCount = 0;

    const path = generateHamiltonianPath(n);
    state.solutionPath = path;
    state.startCol = path[0].c;

    const end = path[path.length - 1];
    state.exitCell = { r: end.r, c: end.c };

    // Choose a single valid exit attachment strictly on Left, Right, or Bottom
    const exitOptions = [];
    if (end.r === n - 1) exitOptions.push(2); // Bottom
    if (end.c === 0) exitOptions.push(3);     // Left
    if (end.c === n - 1) exitOptions.push(1); // Right
    state.exitDir = exitOptions[Math.floor(Math.random() * exitOptions.length)];

    // Create empty grid
    const grid = Array.from({ length: n }, () => new Array(n));

    for (let i = 0; i < path.length; i++) {
      const curr = path[i];
      const prevDir = i === 0 ? 0 : directionBetween(curr, path[i - 1]);
      const nextDir = i === path.length - 1 ? state.exitDir : directionBetween(curr, path[i + 1]);

      let type;
      let solvedRot;

      if ((prevDir + 2) % 4 === nextDir) {
        type = "straight";
        solvedRot = prevDir === 0 || prevDir === 2 ? 0 : 1;
      } else {
        type = "corner";
        for (let r = 0; r < 4; r++) {
          const p1 = r;
          const p2 = (r + 1) % 4;
          if ((p1 === prevDir && p2 === nextDir) || (p2 === prevDir && p1 === nextDir)) {
            solvedRot = r;
            break;
          }
        }
      }

      // Scramble tile rotation (favoring non-solved orientations)
      let startRot;
      if (type === "straight") {
        startRot = Math.random() < 0.7 ? (solvedRot + 1) % 2 : solvedRot;
      } else {
        const wrongRots = [0, 1, 2, 3].filter((r) => r !== solvedRot);
        startRot = Math.random() < 0.8
          ? wrongRots[Math.floor(Math.random() * wrongRots.length)]
          : solvedRot;
      }

      grid[curr.r][curr.c] = {
        r: curr.r,
        c: curr.c,
        type,
        solvedRot,
        initialRot: startRot,
        rot: startRot,
        visualDeg: startRot * 90,
        el: null,
        rotorEl: null
      };
    }

    // Ensure puzzle never starts already solved
    const startTile = grid[0][state.startCol];
    if (isTileSolved(startTile)) {
      startTile.rot = (startTile.rot + 1) % 4;
      startTile.initialRot = startTile.rot;
      startTile.visualDeg = startTile.rot * 90;
    }

    state.grid = grid;

    // Reset UI
    winModal.classList.add("hidden");
    boardGrid.classList.remove("won");
    progressFillEl.classList.remove("won");
    movesCountEl.textContent = "0";
    timerDisplayEl.textContent = "00:00";
    totalCountEl.textContent = String(n * n);
    setStatus("Route the single stream through every circle to the exit.");

    renderBoard();
    positionPorts();
    updateFlow(false);
  }

  function createPipeSVG(type) {
    const pathD = type === "straight"
      ? "M 50 0 L 50 100"
      : "M 50 0 L 50 50 L 100 50";

    return `
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <path class="pipe-casing" d="${pathD}" />
        <circle class="circle-casing" cx="50" cy="50" r="24" />
        <path class="pipe-hollow" d="${pathD}" />
        <circle class="circle-hollow" cx="50" cy="50" r="17" />
        <path class="pipe-liquid" d="${pathD}" />
        <path class="pipe-highlight" d="${pathD}" />
        <circle class="circle-liquid" cx="50" cy="50" r="13.5" />
      </svg>
    `;
  }

  function renderBoard() {
    const n = state.size;
    document.documentElement.style.setProperty("--grid-size", String(n));
    boardGrid.innerHTML = "";

    const fragment = document.createDocumentFragment();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const tile = state.grid[r][c];
        const tileEl = document.createElement("div");
        tileEl.className = "tile";
        tileEl.dataset.r = String(r);
        tileEl.dataset.c = String(c);

        const rotorEl = document.createElement("div");
        rotorEl.className = "tile-rotor";
        rotorEl.style.transform = `rotate(${tile.visualDeg}deg)`;
        rotorEl.innerHTML = createPipeSVG(tile.type);

        tileEl.appendChild(rotorEl);
        tile.el = tileEl;
        tile.rotorEl = rotorEl;

        tileEl.addEventListener("click", () => rotateTile(r, c, 1));
        tileEl.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          rotateTile(r, c, -1);
        });

        fragment.appendChild(tileEl);
      }
    }
    boardGrid.appendChild(fragment);
  }

  function positionPorts() {
    const n = state.size;
    // Top inlet aligned with entry column
    portInlet.style.left = `${(state.startCol / n) * 100}%`;

    // Reset outlet positioning before applying active side
    portOutlet.style.left = "";
    portOutlet.style.right = "";
    portOutlet.style.top = "";
    portOutlet.style.bottom = "";
    portOutlet.classList.remove("active", "won");

    const side = SIDE_NAMES[state.exitDir];
    portOutlet.dataset.side = side;

    if (side === "bottom") {
      portOutlet.style.left = `${(state.exitCell.c / n) * 100}%`;
    } else if (side === "left" || side === "right") {
      portOutlet.style.top = `${(state.exitCell.r / n) * 100}%`;
    }
  }

  function rotateTile(r, c, delta) {
    if (state.won) return;

    if (!state.started) {
      state.started = true;
      startTimer();
    }

    const tile = state.grid[r][c];
    tile.visualDeg += delta * 90;
    tile.rot = ((tile.rot + delta) % 4 + 4) % 4;
    tile.rotorEl.style.transform = `rotate(${tile.visualDeg}deg)`;

    state.moves += 1;
    movesCountEl.textContent = String(state.moves);
    playTone(300, 0.045, "sine", 0.035);

    updateFlow(true);
  }

  function updateFlow(allowSound) {
    const n = state.size;
    const total = n * n;

    // Clear previous fill states
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const el = state.grid[r][c].el;
        el.classList.remove("filled");
        el.style.setProperty("--flow-delay", "0ms");
      }
    }

    // Trace single non-branching stream from the top inlet
    const visited = new Set();
    const flowOrder = [];
    let r = 0;
    let c = state.startCol;
    let inDir = 0; // Entering from Top edge
    let reachedExit = false;

    while (r >= 0 && r < n && c >= 0 && c < n) {
      const key = r * n + c;
      if (visited.has(key)) break;

      const tile = state.grid[r][c];
      const [p1, p2] = getActivePorts(tile);

      // Stream can only enter if this tile opens toward inDir
      if (p1 !== inDir && p2 !== inDir) break;

      visited.add(key);
      flowOrder.push(tile);

      const outDir = p1 === inDir ? p2 : p1;

      // Check if stream reached the single exit attachment
      if (r === state.exitCell.r && c === state.exitCell.c && outDir === state.exitDir) {
        reachedExit = true;
        break;
      }

      r += DR[outDir];
      c += DC[outDir];
      inDir = (outDir + 2) % 4;
    }

    // Apply smooth staggered liquid cascade
    const stepDelay = Math.max(12, Math.min(28, Math.floor(240 / total)));
    flowOrder.forEach((tile, index) => {
      tile.el.style.setProperty("--flow-delay", `${index * stepDelay}ms`);
      tile.el.classList.add("filled");
    });

    const filled = flowOrder.length;
    filledCountEl.textContent = String(filled);
    progressFillEl.style.width = `${(filled / total) * 100}%`;

    portOutlet.classList.toggle("active", reachedExit);

    if (allowSound && filled > state.lastFilledCount && !(reachedExit && filled === total)) {
      playTone(420 + Math.min(filled * 14, 380), 0.07, "sine", 0.04);
    }
    state.lastFilledCount = filled;

    // Check victory condition: exit reached AND all circles filled
    if (reachedExit && filled === total) {
      handleWin();
    } else if (reachedExit && filled < total) {
      const remaining = total - filled;
      setStatus(
        `Exit reached, but ${remaining} circle${remaining === 1 ? "" : "s"} still empty — loop through all circles!`,
        "warn"
      );
    } else {
      setStatus("Route the single stream through every circle to the exit.");
    }
  }

  function handleWin() {
    state.won = true;
    stopTimer();
    boardGrid.classList.add("won");
    progressFillEl.classList.add("won");
    portOutlet.classList.add("won");
    setStatus("All circles filled! Flow complete.", "success");
    playWinChord();

    const diffLabel = DIFFICULTIES[state.difficulty].label;
    winStatsEl.textContent = `${diffLabel} (${state.size}×${state.size}) • ${state.moves} moves • ${formatTime(state.seconds)}`;
    setTimeout(() => {
      winModal.classList.remove("hidden");
    }, 450);
  }

  function giveHint() {
    if (state.won) return;

    // Find the earliest misaligned tile along the true maze path
    for (const pos of state.solutionPath) {
      const tile = state.grid[pos.r][pos.c];
      if (!isTileSolved(tile)) {
        if (!state.started) {
          state.started = true;
          startTimer();
        }

        const targetRot = tile.solvedRot;
        const diff = (targetRot - tile.rot + 4) % 4;
        const turnSteps = diff === 3 ? -1 : diff;

        tile.visualDeg += turnSteps * 90;
        tile.rot = targetRot;
        tile.rotorEl.style.transform = `rotate(${tile.visualDeg}deg)`;

        tile.el.classList.remove("hint-flash");
        void tile.el.offsetWidth; // Restart CSS animation
        tile.el.classList.add("hint-flash");

        state.moves += 1;
        movesCountEl.textContent = String(state.moves);
        playTone(580, 0.08, "triangle", 0.05);
        updateFlow(false);
        return;
      }
    }
  }

  function resetCurrentPuzzle() {
    if (!state.grid.length) return;
    stopTimer();
    state.moves = 0;
    state.seconds = 0;
    state.started = false;
    state.won = false;
    state.lastFilledCount = 0;

    winModal.classList.add("hidden");
    boardGrid.classList.remove("won");
    progressFillEl.classList.remove("won");
    portOutlet.classList.remove("active", "won");
    movesCountEl.textContent = "0";
    timerDisplayEl.textContent = "00:00";

    for (let r = 0; r < state.size; r++) {
      for (let c = 0; c < state.size; c++) {
        const tile = state.grid[r][c];
        tile.rot = tile.initialRot;
        tile.visualDeg = tile.initialRot * 90;
        tile.rotorEl.style.transform = `rotate(${tile.visualDeg}deg)`;
      }
    }

    updateFlow(false);
  }

  function setStatus(message, type = "") {
    statusBannerEl.textContent = message;
    statusBannerEl.className = `status-banner ${type}`.trim();
  }

  function formatTime(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function startTimer() {
    stopTimer();
    state.timerId = setInterval(() => {
      state.seconds += 1;
      timerDisplayEl.textContent = formatTime(state.seconds);
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  // Event Listeners
  document.querySelectorAll(".diff-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextDiff = btn.dataset.difficulty;
      if (!DIFFICULTIES[nextDiff]) return;
      state.difficulty = nextDiff;

      document.querySelectorAll(".diff-btn").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });

      buildPuzzle();
    });
  });

  document.getElementById("btn-new").addEventListener("click", buildPuzzle);
  document.getElementById("btn-reset").addEventListener("click", resetCurrentPuzzle);
  document.getElementById("btn-hint").addEventListener("click", giveHint);
  document.getElementById("btn-play-again").addEventListener("click", buildPuzzle);

  btnSound.addEventListener("click", () => {
    state.soundOn = !state.soundOn;
    btnSound.textContent = state.soundOn ? "Sound: ON" : "Sound: OFF";
  });

  // Boot
  buildPuzzle();
})();
