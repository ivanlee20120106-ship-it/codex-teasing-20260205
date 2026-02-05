const GRID_SIZE = 20;
const INITIAL_LENGTH = 3;
const MIN_SNAKE_LENGTH = 3;
const DIFFICULTY = {
  minLevel: 1,
  maxLevel: 10,
  baseTickMs: 220,
  minTickMs: 90,
  scoreScale: 12,
};

const SPEED_PRESETS = {
  slow: 1.25,
  normal: 1,
  fast: 0.85,
};

const MIN_TICK_MS = 70;

const DEFAULT_SETTINGS = {
  walls: "on",
  speed: "normal",
};

const SPECIAL_FOOD = {
  chance: 0.25,
  ttlMs: 7000,
  effectMs: 6000,
  bonusLabelMs: 1600,
  shieldMs: 9000,
  ghostMs: 6000,
};

const SPECIAL_FOOD_TYPES = {
  bonus: { id: "bonus", label: "Bonus +3", color: "#fbbf24", bonus: 3 },
  slow: { id: "slow", label: "Slow Mode", color: "#38bdf8", speedFactor: 1.25 },
  fast: { id: "fast", label: "Fast Mode", color: "#f43f5e", speedFactor: 0.8 },
  shield: { id: "shield", label: "Shield Ready", color: "#a855f7", shield: 1 },
  ghost: { id: "ghost", label: "Ghost Mode", color: "#22d3ee", ghost: true },
  shrink: { id: "shrink", label: "Shrink -2", color: "#fb7185", shrink: 2 },
};

const SPECIAL_FOOD_IDS = Object.keys(SPECIAL_FOOD_TYPES);

let audioContext = null;
let audioUnlocked = false;
let lastPowerupSoundAt = 0;

const DIRECTIONS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const OPPOSITE = {
  up: "down",
  down: "up",
  left: "right",
  right: "left",
};

const dpadPulseTimers = new Map();

const canvas = document.getElementById("board");
const ctx = canvas.getContext("2d");
const scoreEl = document.getElementById("score");
const bestScoreEl = document.getElementById("best-score");
const statusEl = document.getElementById("status");
const overlayEl = document.getElementById("overlay");
const boardFrameEl = document.querySelector(".board-frame");
const powerupToastEl = document.getElementById("powerup-toast");
const startBtn = document.getElementById("start");
const pauseBtn = document.getElementById("pause");
const restartBtn = document.getElementById("restart");
const shareBtn = document.getElementById("share");
const copyLinkBtn = document.getElementById("copy-link");
const shareStatusEl = document.getElementById("share-status");
const challengeTextEl = document.getElementById("challenge-text");
const playerNameInput = document.getElementById("player-name");
const wallsSelect = document.getElementById("walls-select");
const speedSelect = document.getElementById("speed-select");

const STORAGE_KEYS = {
  bestScore: "snake_best_score",
  shareId: "snake_share_id",
  playerName: "snake_player_name",
  settings: "snake_settings_v1",
  metrics: "snake_metrics_v1",
  acceptedInvites: "snake_invite_accepted_v1",
};

let settings = loadSettings();
let state = createInitialState();
let timerId = null;
let currentTickMs = null;
let bestScore = loadBestScore();
let playerName = loadPlayerName();
const metrics = loadMetrics();
const challengeState = readChallengeParams();

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getAudioContext() {
  try {
    if (!audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioContext = AudioCtx ? new AudioCtx() : null;
    }
    return audioContext;
  } catch (error) {
    return null;
  }
}

function unlockAudio() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }
  if (ctx.state === "suspended") {
    ctx.resume();
  }
  audioUnlocked = true;
}

function playTone(frequency, duration, type = "sine", gainValue = 0.05) {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }
  const now = ctx.currentTime;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, now);
  gain.gain.setValueAtTime(gainValue, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start(now);
  oscillator.stop(now + duration);
}

function playPowerupSound() {
  if (!audioUnlocked) {
    return;
  }
  const now = Date.now();
  if (now - lastPowerupSoundAt < 200) {
    return;
  }
  lastPowerupSoundAt = now;
  playTone(640, 0.08, "triangle", 0.06);
  window.setTimeout(() => playTone(860, 0.08, "triangle", 0.05), 90);
}

function adjustDifficulty(score, currentSettings = DEFAULT_SETTINGS, effects = null) {
  const { minLevel, maxLevel, baseTickMs, minTickMs, scoreScale } = DIFFICULTY;
  const speedFactor = SPEED_PRESETS[currentSettings.speed] || 1;
  const effectFactor =
    effects && effects.speed && effects.speed.factor ? effects.speed.factor : 1;
  const normalized = 1 - Math.exp(-score / scoreScale);
  const level = clamp(
    minLevel + Math.floor(normalized * (maxLevel - minLevel)),
    minLevel,
    maxLevel
  );
  const progress = (level - minLevel) / (maxLevel - minLevel || 1);
  const eased = Math.pow(progress, 1.25);
  const baseTick = baseTickMs - (baseTickMs - minTickMs) * eased;
  const tickMs = Math.max(MIN_TICK_MS, Math.round(baseTick * speedFactor * effectFactor));

  return { level, tickMs };
}

function safeReadJSON(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    return JSON.parse(raw);
  } catch (error) {
    return fallback;
  }
}

function safeWriteJSON(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    // Ignore storage errors (private mode or storage blocked).
  }
}

function loadSettings() {
  const stored = safeReadJSON(STORAGE_KEYS.settings, {});
  const walls = stored && stored.walls === "wrap" ? "wrap" : DEFAULT_SETTINGS.walls;
  const speed =
    stored && SPEED_PRESETS[stored.speed] ? stored.speed : DEFAULT_SETTINGS.speed;
  return { walls, speed };
}

function saveSettings(next) {
  safeWriteJSON(STORAGE_KEYS.settings, next);
}

function normalizeName(value) {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.slice(0, 18);
}

function loadPlayerName() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEYS.playerName);
    return normalizeName(stored || "");
  } catch (error) {
    return "";
  }
}

function savePlayerName(name) {
  try {
    if (name) {
      window.localStorage.setItem(STORAGE_KEYS.playerName, name);
      return;
    }
    window.localStorage.removeItem(STORAGE_KEYS.playerName);
  } catch (error) {
    // Ignore storage errors.
  }
}

function loadBestScore() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEYS.bestScore);
    const parsed = Number.parseInt(stored, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  } catch (error) {
    return 0;
  }
}

function saveBestScore(score) {
  try {
    window.localStorage.setItem(STORAGE_KEYS.bestScore, String(score));
  } catch (error) {
    // Ignore storage errors.
  }
}

function loadMetrics() {
  const stored = safeReadJSON(STORAGE_KEYS.metrics, null);
  const base = stored && typeof stored === "object" ? stored : {};
  return {
    share_clicked: base.share_clicked || 0,
    invite_accepted: base.invite_accepted || 0,
  };
}

function trackEvent(name, data = {}) {
  metrics[name] = (metrics[name] || 0) + 1;
  safeWriteJSON(STORAGE_KEYS.metrics, metrics);
  window.snakeMetrics = { ...metrics };
  window.dispatchEvent(
    new CustomEvent("snake:track", {
      detail: { name, data, ts: Date.now() },
    })
  );
}

function getShareId() {
  try {
    const existing = window.localStorage.getItem(STORAGE_KEYS.shareId);
    if (existing) {
      return existing;
    }
    const id = Math.random().toString(36).slice(2, 10);
    window.localStorage.setItem(STORAGE_KEYS.shareId, id);
    return id;
  } catch (error) {
    return Math.random().toString(36).slice(2, 10);
  }
}

function readChallengeParams() {
  const params = new URLSearchParams(window.location.search);
  const challenge = Number.parseInt(params.get("challenge"), 10);
  const from = params.get("from");
  const name = normalizeName(params.get("name") || "");
  return {
    score: Number.isFinite(challenge) ? challenge : null,
    from: from && from.trim().length > 0 ? from : null,
    name: name || null,
  };
}

function loadAcceptedInvites() {
  const stored = safeReadJSON(STORAGE_KEYS.acceptedInvites, []);
  return Array.isArray(stored) ? stored : [];
}

function markInviteAccepted(fromId) {
  const accepted = loadAcceptedInvites();
  if (accepted.includes(fromId)) {
    return;
  }
  accepted.push(fromId);
  safeWriteJSON(STORAGE_KEYS.acceptedInvites, accepted.slice(-50));
}

function handleInviteAcceptance(challenge) {
  if (!challenge.from) {
    return;
  }
  const ownId = getShareId();
  if (challenge.from === ownId) {
    return;
  }
  const accepted = loadAcceptedInvites();
  if (accepted.includes(challenge.from)) {
    return;
  }
  trackEvent("invite_accepted", {
    from: challenge.from,
    challenge: challenge.score,
    name: challenge.name,
  });
  markInviteAccepted(challenge.from);
}

function buildShareUrl(score) {
  const url = new URL(window.location.href);
  url.searchParams.delete("from");
  url.searchParams.set("challenge", String(score));
  url.searchParams.set("from", getShareId());
  if (playerName) {
    url.searchParams.set("name", playerName);
  } else {
    url.searchParams.delete("name");
  }
  return url.toString();
}

async function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      // Fall through to legacy copy.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "absolute";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.select();
  const success = document.execCommand("copy");
  document.body.removeChild(textarea);
  return success;
}

function setShareStatus(message, tone = "success") {
  shareStatusEl.textContent = message;
  shareStatusEl.dataset.tone = tone;
}

function applySettings(next) {
  settings = { ...settings, ...next };
  saveSettings(settings);
  const difficulty = adjustDifficulty(state.score, settings, state.effects);
  state = { ...state, tickMs: difficulty.tickMs, difficultyLevel: difficulty.level };
  if (boardFrameEl) {
    boardFrameEl.dataset.walls = settings.walls;
  }
  if (state.status === "running") {
    startTimer(state.tickMs);
  }
  render();
}

function buildShareMessage(score) {
  if (playerName) {
    return `${playerName} scored ${score} in Snake. Can you beat it?`;
  }
  return `I scored ${score} in Snake. Can you beat it?`;
}

async function shareScore(trigger) {
  const score = state.score;
  const shareUrl = buildShareUrl(score);
  const shareData = {
    title: "Snake Challenge",
    text: buildShareMessage(score),
    url: shareUrl,
  };

  const prefersNativeShare = trigger === "share" && navigator.share;
  const method = prefersNativeShare ? "webshare" : "copy";
  trackEvent("share_clicked", { score, trigger, method });

  if (prefersNativeShare) {
    try {
      await navigator.share(shareData);
      setShareStatus("Share sheet opened. Challenge link ready!");
      return;
    } catch (error) {
      if (error && error.name === "AbortError") {
        setShareStatus("Share canceled.", "muted");
        return;
      }
    }
  }

  const copied = await copyToClipboard(shareUrl);
  if (copied) {
    setShareStatus("Challenge link copied!");
  } else {
    setShareStatus("Copy failed. Try the Share button instead.", "muted");
  }
}

function updateSharePanel() {
  const isGameOver = state.status === "gameover";
  shareBtn.disabled = !isGameOver;
  copyLinkBtn.disabled = !isGameOver;

  if (!isGameOver) {
    if (challengeState.score !== null) {
      const challenger = challengeState.name ? ` from ${challengeState.name}` : "";
      challengeTextEl.textContent = `Challenge${challenger}: beat ${challengeState.score}. Play a round to share.`;
    } else {
      challengeTextEl.textContent = "Finish a round to unlock sharing and challenge a friend.";
    }
    shareStatusEl.textContent = "";
    return;
  }

  if (challengeState.score !== null) {
    const challenger = challengeState.name ? ` from ${challengeState.name}` : "";
    if (state.score > challengeState.score) {
      challengeTextEl.textContent = `You beat ${challengeState.score}${challenger}! Share your score to pass it on.`;
      return;
    }
    challengeTextEl.textContent = `Challenge${challenger} score: ${challengeState.score}. Share your score to challenge a friend.`;
    return;
  }

  if (bestScore > 0 && state.score === bestScore) {
    challengeTextEl.textContent = `New best score: ${state.score}. Share it to challenge a friend.`;
  } else {
    challengeTextEl.textContent = `Score ${state.score}. Share it to challenge a friend.`;
  }
}

function createInitialState() {
  const center = Math.floor(GRID_SIZE / 2);
  const snake = [];

  for (let i = 0; i < INITIAL_LENGTH; i += 1) {
    snake.push({ x: center - i, y: center });
  }

  const difficulty = adjustDifficulty(0, settings, null);

  return {
    gridSize: GRID_SIZE,
    snake,
    direction: "right",
    pendingDirection: "right",
    food: placeFood(snake, GRID_SIZE),
    specialFood: null,
    effects: {
      speed: null,
      ghost: null,
      shield: { count: 0, expiresAt: 0 },
    },
    powerupCue: null,
    score: 0,
    difficultyLevel: difficulty.level,
    tickMs: difficulty.tickMs,
    status: "ready",
  };
}

function placeFood(snake, gridSize, rng = Math.random, extraBlocked = new Set()) {
  const occupied = new Set(snake.map((segment) => `${segment.x},${segment.y}`));
  if (extraBlocked && extraBlocked.size) {
    extraBlocked.forEach((key) => occupied.add(key));
  }
  const total = gridSize * gridSize - occupied.size;

  if (total <= 0) {
    return null;
  }

  let target = Math.floor(rng() * total);

  for (let y = 0; y < gridSize; y += 1) {
    for (let x = 0; x < gridSize; x += 1) {
      if (!occupied.has(`${x},${y}`)) {
        if (target === 0) {
          return { x, y };
        }
        target -= 1;
      }
    }
  }

  return null;
}

function randomSpecialType(rng = Math.random) {
  const index = Math.floor(rng() * SPECIAL_FOOD_IDS.length);
  return SPECIAL_FOOD_TYPES[SPECIAL_FOOD_IDS[index]];
}

function createSpecialFood(position, type, now) {
  return {
    x: position.x,
    y: position.y,
    type: type.id,
    expiresAt: now + SPECIAL_FOOD.ttlMs,
  };
}

function shouldSpawnSpecial(rng = Math.random) {
  return rng() < SPECIAL_FOOD.chance;
}

function nextState(current) {
  if (current.status !== "running") {
    return current;
  }

  const now = Date.now();
  let specialFood = current.specialFood;
  let powerupCue = current.powerupCue;
  const baseEffects = current.effects || {
    speed: null,
    ghost: null,
    shield: { count: 0, expiresAt: 0 },
  };
  const effects = {
    speed: baseEffects.speed ? { ...baseEffects.speed } : null,
    ghost: baseEffects.ghost ? { ...baseEffects.ghost } : null,
    shield: baseEffects.shield
      ? { count: baseEffects.shield.count || 0, expiresAt: baseEffects.shield.expiresAt || 0 }
      : { count: 0, expiresAt: 0 },
  };

  if (specialFood && specialFood.expiresAt <= now) {
    specialFood = null;
  }
  if (powerupCue && powerupCue.expiresAt <= now) {
    powerupCue = null;
  }
  if (effects.speed && effects.speed.expiresAt <= now) {
    effects.speed = null;
  }
  if (effects.ghost && effects.ghost.expiresAt <= now) {
    effects.ghost = null;
  }
  if (effects.shield.count > 0 && effects.shield.expiresAt <= now) {
    effects.shield = { count: 0, expiresAt: 0 };
  }

  const nextDirection = current.pendingDirection;
  const vector = DIRECTIONS[nextDirection];
  const head = current.snake[0];
  const newHead = { x: head.x + vector.x, y: head.y + vector.y };
  let wallCollision = false;

  if (settings.walls === "wrap") {
    if (newHead.x < 0) {
      newHead.x = current.gridSize - 1;
    } else if (newHead.x >= current.gridSize) {
      newHead.x = 0;
    }

    if (newHead.y < 0) {
      newHead.y = current.gridSize - 1;
    } else if (newHead.y >= current.gridSize) {
      newHead.y = 0;
    }
  } else if (
    newHead.x < 0 ||
    newHead.y < 0 ||
    newHead.x >= current.gridSize ||
    newHead.y >= current.gridSize
  ) {
    wallCollision = true;
  }

  if (wallCollision) {
    if (effects.shield.count > 0) {
      effects.shield.count -= 1;
      powerupCue = {
        label: "Shield absorbed!",
        color: SPECIAL_FOOD_TYPES.shield.color,
        expiresAt: now + SPECIAL_FOOD.bonusLabelMs,
      };
      return {
        ...current,
        direction: nextDirection,
        pendingDirection: nextDirection,
        specialFood,
        effects,
        powerupCue,
      };
    }
    return { ...current, status: "gameover" };
  }

  const willEat = current.food && newHead.x === current.food.x && newHead.y === current.food.y;
  const willEatSpecial =
    specialFood && newHead.x === specialFood.x && newHead.y === specialFood.y;
  const specialType = willEatSpecial ? SPECIAL_FOOD_TYPES[specialFood.type] : null;
  const growOnSpecial = willEatSpecial && !(specialType && specialType.shrink);
  const willGrow = willEat || growOnSpecial;
  const bodyToCheck = willGrow ? current.snake : current.snake.slice(0, -1);

  const hitBody = bodyToCheck.some(
    (segment) => segment.x === newHead.x && segment.y === newHead.y
  );

  if (hitBody && !effects.ghost) {
    if (effects.shield.count > 0) {
      effects.shield.count -= 1;
      powerupCue = {
        label: "Shield absorbed!",
        color: SPECIAL_FOOD_TYPES.shield.color,
        expiresAt: now + SPECIAL_FOOD.bonusLabelMs,
      };
      return {
        ...current,
        direction: nextDirection,
        pendingDirection: nextDirection,
        specialFood,
        effects,
        powerupCue,
      };
    }
    return { ...current, status: "gameover" };
  }

  const newSnake = [newHead, ...current.snake];
  if (!willGrow) {
    newSnake.pop();
  }

  if (specialType && specialType.shrink && willEatSpecial) {
    const removable = Math.max(0, newSnake.length - MIN_SNAKE_LENGTH);
    const removeCount = Math.min(specialType.shrink, removable);
    if (removeCount > 0) {
      newSnake.splice(-removeCount, removeCount);
    }
  }

  let newFood = current.food;
  let newScore = current.score;
  let newSpecialFood = specialFood;
  let newPowerupCue = powerupCue;

  if (willEat) {
    newScore += 1;
    const blocked = new Set();
    if (specialFood) {
      blocked.add(`${specialFood.x},${specialFood.y}`);
    }
    newFood = placeFood(newSnake, current.gridSize, Math.random, blocked);

    if (!specialFood && newFood && shouldSpawnSpecial()) {
      const specialBlocked = new Set([`${newFood.x},${newFood.y}`]);
      const specialSpot = placeFood(newSnake, current.gridSize, Math.random, specialBlocked);
      if (specialSpot) {
        const type = randomSpecialType();
        newSpecialFood = createSpecialFood(specialSpot, type, now);
        newPowerupCue = {
          label: `Power-up: ${type.label}`,
          color: type.color,
          expiresAt: now + SPECIAL_FOOD.bonusLabelMs,
        };
        playPowerupSound();
      }
    }
  }

  if (willEatSpecial && specialFood) {
    const type = specialType || SPECIAL_FOOD_TYPES[specialFood.type];
    if (type) {
      if (type.bonus) {
        newScore += type.bonus;
      }
      if (type.speedFactor) {
        effects.speed = {
          label: type.label,
          factor: type.speedFactor,
          expiresAt: now + SPECIAL_FOOD.effectMs,
        };
      }
      if (type.ghost) {
        effects.ghost = {
          label: type.label,
          expiresAt: now + SPECIAL_FOOD.ghostMs,
        };
      }
      if (type.shield) {
        const nextCount = (effects.shield.count || 0) + type.shield;
        effects.shield = { count: nextCount, expiresAt: now + SPECIAL_FOOD.shieldMs };
      }
      if (!type.speedFactor && !type.ghost && !type.shield) {
        newPowerupCue = {
          label: type.label,
          color: type.color,
          expiresAt: now + SPECIAL_FOOD.bonusLabelMs,
        };
      }
    }
    newSpecialFood = null;
  }

  const difficulty = adjustDifficulty(newScore, settings, effects);

  return {
    ...current,
    snake: newSnake,
    direction: nextDirection,
    pendingDirection: nextDirection,
    food: newFood,
    specialFood: newSpecialFood,
    effects,
    powerupCue: newPowerupCue,
    score: newScore,
    difficultyLevel: difficulty.level,
    tickMs: difficulty.tickMs,
    status: newFood ? "running" : "gameover",
  };
}

function step() {
  const previousTick = currentTickMs;
  state = nextState(state);
  if (state.score > bestScore) {
    bestScore = state.score;
    saveBestScore(bestScore);
  }
  render();

  if (state.status === "gameover") {
    stopTimer();
    return;
  }

  // Only adjust the timer when score changes and the tick actually shifts.
  if (state.status === "running" && state.tickMs !== previousTick) {
    startTimer(state.tickMs);
  }
}

function startTimer(tickMs = state.tickMs) {
  if (timerId && currentTickMs === tickMs) {
    return;
  }

  stopTimer();
  timerId = window.setInterval(step, tickMs);
  currentTickMs = tickMs;
}

function stopTimer() {
  if (!timerId) {
    return;
  }

  window.clearInterval(timerId);
  timerId = null;
  currentTickMs = null;
}

function startGame() {
  if (state.status === "running" || state.status === "gameover") {
    return;
  }

  unlockAudio();
  state = { ...state, status: "running" };
  startTimer();
  render();
}

function pauseGame() {
  if (state.status === "gameover") {
    return;
  }

  if (state.status === "running") {
    state = { ...state, status: "paused" };
    stopTimer();
    render();
    return;
  }

  if (state.status === "paused") {
    startGame();
  }
}

function restartGame() {
  stopTimer();
  state = createInitialState();
  startGame();
}

function setDirection(next) {
  if (state.status === "gameover") {
    return;
  }

  if (!DIRECTIONS[next]) {
    return;
  }

  if (OPPOSITE[next] === state.direction) {
    return;
  }

  state = { ...state, pendingDirection: next };

  if (state.status === "ready") {
    startGame();
  }
}

function handleKey(event) {
  const target = event.target;
  const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
  if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
    return;
  }

  unlockAudio();
  const key = event.key.toLowerCase();
  const map = {
    arrowup: "up",
    w: "up",
    arrowdown: "down",
    s: "down",
    arrowleft: "left",
    a: "left",
    arrowright: "right",
    d: "right",
  };

  if (key === " " || key === "p") {
    event.preventDefault();
    pauseGame();
    return;
  }

  if (map[key]) {
    event.preventDefault();
    const dir = map[key];
    setDirection(dir);
    flashDpad(dir);
  }
}

function handleControlClick(event) {
  const dir = event.currentTarget.dataset.dir;
  if (dir) {
    unlockAudio();
    setDirection(dir);
    flashDpad(dir);
  }
}

function flashDpad(dir) {
  if (!dpadByDir[dir]) {
    return;
  }
  const button = dpadByDir[dir];
  button.classList.add("is-active");
  if (dpadPulseTimers.has(button)) {
    window.clearTimeout(dpadPulseTimers.get(button));
  }
  const timer = window.setTimeout(() => {
    button.classList.remove("is-active");
    dpadPulseTimers.delete(button);
  }, 140);
  dpadPulseTimers.set(button, timer);
}

function resizeCanvas() {
  const available = Math.min(520, window.innerWidth - 48);
  const cellSize = Math.max(1, Math.floor(available / GRID_SIZE));
  const size = cellSize * GRID_SIZE;

  canvas.width = size;
  canvas.height = size;
  render();
}

function render() {
  const size = canvas.width;
  const cell = size / state.gridSize;
  const inset = Math.max(1, Math.floor(cell * 0.08));
  const now = Date.now();

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = "#0b1020";
  ctx.fillRect(0, 0, size, size);

  if (state.food) {
    drawCell(state.food.x, state.food.y, "#f97316");
  }

  if (state.specialFood) {
    const type = SPECIAL_FOOD_TYPES[state.specialFood.type];
    const color = type ? type.color : "#fbbf24";
    drawCell(state.specialFood.x, state.specialFood.y, color);
    const pulse = 0.45 + 0.35 * Math.sin(now / 160);
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, cell * 0.12);
    ctx.strokeRect(
      state.specialFood.x * cell + inset * 0.5,
      state.specialFood.y * cell + inset * 0.5,
      cell - inset,
      cell - inset
    );
    ctx.restore();
  }

  state.snake.forEach((segment, index) => {
    drawCell(segment.x, segment.y, index === 0 ? "#16a34a" : "#22c55e");
  });

  scoreEl.textContent = state.score;
  bestScoreEl.textContent = bestScore;
  statusEl.textContent = statusLabel();
  overlayEl.textContent = overlayMessage();
  overlayEl.classList.toggle("visible", state.status !== "running");
  updateSharePanel();
  if (powerupToastEl) {
    const activeCue =
      state.powerupCue && state.powerupCue.expiresAt > now ? state.powerupCue : null;
    if (activeCue) {
      powerupToastEl.textContent = activeCue.label;
      powerupToastEl.style.setProperty("--toast-color", activeCue.color);
      powerupToastEl.classList.add("visible");
    } else {
      powerupToastEl.textContent = "";
      powerupToastEl.classList.remove("visible");
    }
  }

  function drawCell(x, y, color) {
    ctx.fillStyle = color;
    ctx.fillRect(
      x * cell + inset,
      y * cell + inset,
      cell - inset * 2,
      cell - inset * 2
    );
  }
}

function statusLabel() {
  const effectLabel = buildEffectLabel();
  if (state.status === "ready") {
    return "Ready";
  }
  if (state.status === "paused") {
    return `Paused${effectLabel}`;
  }
  if (state.status === "gameover") {
    return state.food ? "Game Over" : "You Win";
  }
  return `Running${effectLabel}`;
}

function buildEffectLabel() {
  const labels = [];
  if (state.effects) {
    if (state.effects.speed && state.effects.speed.label) {
      labels.push(state.effects.speed.label);
    }
    if (state.effects.ghost && state.effects.ghost.label) {
      labels.push(state.effects.ghost.label);
    }
    if (state.effects.shield && state.effects.shield.count > 0) {
      labels.push(`Shield x${state.effects.shield.count}`);
    }
  }
  return labels.length ? ` • ${labels.join(" • ")}` : "";
}

function overlayMessage() {
  if (state.status === "ready") {
    if (challengeState.score !== null) {
      const challenger = challengeState.name ? ` from ${challengeState.name}` : "";
      return `Challenge${challenger}: beat ${challengeState.score}. Press Start.`;
    }
    return "Press Start or an arrow key";
  }
  if (state.status === "paused") {
    return "Paused";
  }
  if (state.status === "gameover") {
    return state.food ? "Game Over - Press Restart" : "Board Cleared!";
  }
  return "";
}

startBtn.addEventListener("click", startGame);
pauseBtn.addEventListener("click", pauseGame);
restartBtn.addEventListener("click", restartGame);
shareBtn.addEventListener("click", () => shareScore("share"));
copyLinkBtn.addEventListener("click", () => shareScore("copy"));

if (playerNameInput) {
  playerNameInput.value = playerName;
  playerNameInput.addEventListener("input", (event) => {
    playerName = normalizeName(event.target.value);
    savePlayerName(playerName);
  });
  playerNameInput.addEventListener("blur", (event) => {
    const normalized = normalizeName(event.target.value);
    playerName = normalized;
    event.target.value = normalized;
    savePlayerName(playerName);
  });
}

if (wallsSelect) {
  wallsSelect.value = settings.walls === "wrap" ? "wrap" : "on";
  wallsSelect.addEventListener("change", (event) => {
    const value = event.target.value === "wrap" ? "wrap" : "on";
    applySettings({ walls: value });
  });
}

if (speedSelect) {
  speedSelect.value = settings.speed;
  speedSelect.addEventListener("change", (event) => {
    const value = SPEED_PRESETS[event.target.value] ? event.target.value : "normal";
    applySettings({ speed: value });
  });
}

const dpadButtons = Array.from(document.querySelectorAll("[data-dir]"));
const dpadByDir = dpadButtons.reduce((acc, button) => {
  if (button.dataset.dir) {
    acc[button.dataset.dir] = button;
  }
  return acc;
}, {});

dpadButtons.forEach((button) => {
  button.addEventListener("click", handleControlClick);
  button.addEventListener(
    "touchstart",
    (event) => {
      event.preventDefault();
      handleControlClick(event);
    },
    { passive: false }
  );
});

document.addEventListener("keydown", handleKey);
document.addEventListener("pointerdown", unlockAudio, { once: true });
window.addEventListener("resize", resizeCanvas);
window.addEventListener("blur", () => {
  if (state.status === "running") {
    pauseGame();
  }
});

window.snakeMetrics = { ...metrics };
handleInviteAcceptance(challengeState);
if (boardFrameEl) {
  boardFrameEl.dataset.walls = settings.walls;
}
resizeCanvas();
render();
