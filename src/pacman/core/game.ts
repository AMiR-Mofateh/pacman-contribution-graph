import { Utils } from '../../shared/utils/utils';
import { GhostsMovement } from '../movement/ghosts-movement';
import { PacmanMovement } from '../movement/pacman-movement';
import { SVG } from '../renderers/svg';
import { StoreType } from '../types';
import { Random } from './random';
import { Rules } from './rules';

/* ---------- main cycle ---------- */

const stopGame = async (store: StoreType) => {
	clearInterval(store.gameInterval as number);
};

const finalizeGame = (store: StoreType) => {
	const svg = SVG.generateAnimatedSVG(store);
	store.config.svgCallback(svg);
	if (store.config.gameStatsCallback) {
		store.config.gameStatsCallback({
			totalScore: store.pacman.totalPoints,
			steps: store.aliveSteps,
			ghostsEaten: store.pacman.ghostsEaten ?? 0
		});
	}
	store.config.gameOverCallback();
};

const startGame = async (store: StoreType) => {
	store.frameCount = 0;
	store.aliveSteps = 0;
	store.gameHistory = [];
	store.cellEvents = [];
	store.ghosts.forEach((g) => (g.scared = false));
	GhostsMovement.resetGameMode();

	store.grid = Utils.createGridFromData(store);
	store.initialColors = store.grid.map((col) => col.map((cell) => cell.color));

	// The same calendar always plays the same game, in the light and in the dark picture alike.
	Random.seed(Random.seedFromText(store.grid.map((col) => col.map((cell) => `${cell.commitsCount}/${cell.level}`).join(',')).join(';')));

	const remainingCells = () => store.grid.some((row) => row.some((cell) => cell.commitsCount > 0));

	if (remainingCells()) {
		Rules.placePacman(store);
		Rules.placeGhosts(store);
	}

	const MAX_FRAMES = 3000;

	while (remainingCells() && store.gameHistory.length < MAX_FRAMES) {
		await updateGame(store);
	}

	if (remainingCells()) {
		finalizeGame(store);
		return;
	}

	await updateGame(store);
};

/* ---------- utilities ---------- */

export const determineGhostName = Rules.determineGhostName;

/* ---------- update per frame ---------- */

const updateGame = async (store: StoreType) => {
	store.frameCount++;

	Rules.beginFrame(store);

	const remaining = store.grid.some((row) => row.some((c) => c.commitsCount > 0));
	if (!remaining) {
		finalizeGame(store);
		return;
	}

	PacmanMovement.movePacman(store);

	Rules.resolveFrame(store);

	store.pacmanMouthOpen = !store.pacmanMouthOpen;

	if (store.pacman.deadRemainingDuration === 0) {
		store.aliveSteps++;
	}

	pushSnapshot(store);
};

/* ---------- snapshot helper ---------- */
const pushSnapshot = (store: StoreType) => {
	store.gameHistory.push({
		pacman: { ...store.pacman, recentPositions: [...store.pacman.recentPositions] },
		ghosts: store.ghosts.map((g) => ({ ...g }))
	});
};

export const Game = {
	startGame,
	stopGame
};
