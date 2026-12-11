import { GhostsMovement } from '../movement/ghosts-movement';
import { GhostName, StoreType } from '../types';
import { GRID_HEIGHT, PACMAN_DEATH_DURATION, PACMAN_POWERUP_DURATION } from './constants';

/*
 * The rules of one frame, apart from Pac-Man's own choice of move.
 *
 * They live here, away from the game loop, because two callers need exactly the same rules: the game
 * itself and Pac-Man's planner, which plays frames ahead on copies of the game to see what happens.
 * Everything below only touches store.pacman and store.ghosts (and the ghosts' own module state).
 */

/* ---------- positioning helpers ---------- */

const placePacman = (store: StoreType) => {
	store.pacman = {
		x: 0,
		y: 0,
		direction: 'right',
		points: 0,
		totalPoints: 0,
		deadRemainingDuration: 0,
		powerupRemainingDuration: 0,
		recentPositions: [],
		ghostsEaten: 0
	};
};

const placeGhosts = (store: StoreType) => {
	store.ghosts = [
		{
			x: 26,
			y: 2,
			name: 'blinky',
			direction: 'left',
			scared: false,
			target: undefined,
			inHouse: false,
			respawnCounter: 0,
			freezeCounter: 0,
			justReleasedFromHouse: false
		},
		{
			x: 25,
			y: 3,
			name: 'inky',
			direction: 'up',
			scared: false,
			target: undefined,
			inHouse: true,
			respawnCounter: 0,
			freezeCounter: 10,
			justReleasedFromHouse: false
		},
		{
			x: 26,
			y: 3,
			name: 'pinky',
			direction: 'down',
			scared: false,
			target: undefined,
			inHouse: true,
			respawnCounter: 0,
			freezeCounter: 20,
			justReleasedFromHouse: false
		},
		{
			x: 27,
			y: 3,
			name: 'clyde',
			direction: 'up',
			scared: false,
			target: undefined,
			inHouse: true,
			respawnCounter: 0,
			freezeCounter: 30,
			justReleasedFromHouse: false
		}
	];

	store.ghosts.forEach((g) => {
		g.justReleasedFromHouse = false;
		g.respawnCounter = 0;

		if (g.inHouse) {
			if (g.name === 'inky') g.direction = 'up';
			else if (g.name === 'pinky') g.direction = 'down';
			else if (g.name === 'clyde') g.direction = 'up';
		}
	});
};

/** Where Pac-Man comes back after he was caught: the bottom row, below the ghost house. */
const resetPacman = (store: StoreType) => {
	store.pacman.x = 27;
	store.pacman.y = GRID_HEIGHT - 1;
	store.pacman.direction = 'right';
	store.pacman.recentPositions = [];
	store.pacman.target = undefined;
};

const determineGhostName = (index: number): GhostName => {
	const names: GhostName[] = ['blinky', 'inky', 'pinky', 'clyde'];
	return names[index % names.length];
};

/* ---------- the frame, before Pac-Man moves ---------- */

const beginFrame = (store: StoreType) => {
	if (store.pacman.deadRemainingDuration > 0) {
		store.pacman.deadRemainingDuration--;
		if (store.pacman.deadRemainingDuration === 0) {
			resetPacman(store);
			placeGhosts(store);
		}
	}

	if (store.pacman.powerupRemainingDuration > 0) {
		store.pacman.powerupRemainingDuration--;
		if (store.pacman.powerupRemainingDuration === 0) {
			store.ghosts.forEach((g) => {
				if (g.name === 'eyes') return;
				const atBoundary = (g.subX ?? 0) === 0 && (g.subY ?? 0) === 0;
				if (atBoundary) {
					g.scared = false;
				}
			});
			store.pacman.points = 0;
		}
	}

	store.ghosts.forEach((ghost) => {
		if (ghost.inHouse && ghost.respawnCounter && ghost.respawnCounter > 0) {
			ghost.respawnCounter--;
			if (ghost.respawnCounter === 0) {
				ghost.name = ghost.originalName || determineGhostName(store.ghosts.indexOf(ghost));
				ghost.inHouse = false;
				ghost.scared = store.pacman.powerupRemainingDuration > 0;
				ghost.justReleasedFromHouse = true;
			}
		}
		if (ghost.freezeCounter) {
			ghost.freezeCounter--;
			if (ghost.freezeCounter === 0) {
				releaseGhostFromHouse(store, ghost.name);
			}
		}
	});
};

/* ---------- the frame, after Pac-Man moved ---------- */

const resolveFrame = (store: StoreType) => {
	checkCollisions(store);

	if (store.pacman.deadRemainingDuration === 0) {
		GhostsMovement.moveGhosts(store);
		checkCollisions(store);
	}
};

/* ---------- power-up, collisions & house ---------- */

const activatePowerUp = (store: StoreType) => {
	store.pacman.powerupRemainingDuration = PACMAN_POWERUP_DURATION;
	store.ghosts.forEach((g) => {
		if (g.name !== 'eyes') g.scared = true;
	});
};

const checkCollisions = (store: StoreType) => {
	if (store.pacman.deadRemainingDuration) return;

	for (const ghost of store.ghosts) {
		if (ghost.name === 'eyes') continue;

		if (ghost.x === store.pacman.x && ghost.y === store.pacman.y) {
			if (ghost.scared) {
				ghost.originalName = ghost.name;
				ghost.name = 'eyes';
				ghost.scared = false;
				ghost.target = { x: 26, y: 3 };
				ghost.subX = 0;
				ghost.subY = 0;
				store.pacman.points += 10;
				store.pacman.ghostsEaten = (store.pacman.ghostsEaten ?? 0) + 1;
			} else {
				store.pacman.points = 0;
				store.pacman.powerupRemainingDuration = 0;
				if (store.pacman.deadRemainingDuration === 0) {
					store.pacman.deadRemainingDuration = PACMAN_DEATH_DURATION;
				}
				return;
			}
		}
	}
};

const releaseGhostFromHouse = (store: StoreType, name: GhostName) => {
	const ghost = store.ghosts.find((g) => g.name === name && g.inHouse);
	if (ghost) {
		ghost.justReleasedFromHouse = true;
		ghost.y = 2;
		ghost.direction = 'up';
	}
};

export const Rules = {
	placePacman,
	placeGhosts,
	resetPacman,
	determineGhostName,
	beginFrame,
	resolveFrame,
	activatePowerUp,
	checkCollisions
};
