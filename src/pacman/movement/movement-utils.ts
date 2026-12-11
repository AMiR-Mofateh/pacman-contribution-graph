import { getWallsVersion, GRID_HEIGHT, GRID_WIDTH, WALLS } from '../core/constants';
import { Point2d } from '../types';

/* The walls never move during a game, so what follows from them is worked out once and kept. */
let cachedWallsVersion = -1;
let validMovesCache: ([number, number][] | undefined)[] = [];
let nextStepCache = new Map<number, Point2d | null>();

const refreshCaches = () => {
	const version = getWallsVersion();
	if (version !== cachedWallsVersion) {
		cachedWallsVersion = version;
		validMovesCache = [];
		nextStepCache = new Map();
	}
};

const isCell = (x: number, y: number) => (x | 0) === x && (y | 0) === y && x >= 0 && x < GRID_WIDTH && y >= 0 && y < GRID_HEIGHT;

/** The moves the walls allow from a cell. The array is shared between callers: read it, do not change it. */
const getValidMoves = (x: number, y: number): [number, number][] => {
	if (!isCell(x, y)) return computeValidMoves(x, y);
	refreshCaches();
	const key = x * GRID_HEIGHT + y;
	let moves = validMovesCache[key];
	if (!moves) {
		moves = computeValidMoves(x, y);
		validMovesCache[key] = moves;
	}
	return moves;
};

const computeValidMoves = (x: number, y: number): [number, number][] => {
	const directions: [number, number][] = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1]
	];
	return directions.filter(([dx, dy]) => {
		const newX = x + dx;
		const newY = y + dy;

		if (newX < 0 || newX >= GRID_WIDTH || newY < 0 || newY >= GRID_HEIGHT) {
			return false;
		}

		if (dx === -1) {
			return !WALLS.vertical[x][y].active;
		} else if (dx === 1) {
			return !WALLS.vertical[x + 1][y].active;
		} else if (dy === -1) {
			return !WALLS.horizontal[x][y].active;
		} else if (dy === 1) {
			return !WALLS.horizontal[x][y + 1].active;
		}

		return true;
	});
};

const calculateDistance = (x1: number, y1: number, x2: number, y2: number): number => {
	return Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
};

const searchNextStepDijkstra = (start: Point2d, target: Point2d): Point2d | null => {
	if (start.x === target.x && start.y === target.y) return null;

	const pq: { x: number; y: number; cost: number; path: Point2d[] }[] = [{ ...start, cost: 0, path: [] }];
	const visited = new Set<string>([`${start.x},${start.y}`]);

	while (pq.length) {
		pq.sort((a, b) => a.cost - b.cost);
		const { x, y, cost, path } = pq.shift()!;

		for (const [dx, dy] of getValidMoves(x, y)) {
			const nx = x + dx,
				ny = y + dy,
				key = `${nx},${ny}`;

			if (visited.has(key)) continue;
			visited.add(key);

			const newPath = [...path, { x: nx, y: ny }];

			if (nx === target.x && ny === target.y) {
				return newPath.length > 0 ? newPath[0] : null;
			}

			pq.push({ x: nx, y: ny, cost: cost + 1, path: newPath });
		}
	}

	return null;
};

/** The first step of a shortest way from start to target. The answer is shared between callers: read it only. */
const findNextStepDijkstra = (start: Point2d, target: Point2d): Point2d | null => {
	if (!isCell(start.x, start.y) || !isCell(target.x, target.y)) return searchNextStepDijkstra(start, target);
	refreshCaches();
	const key = (start.x * GRID_HEIGHT + start.y) * GRID_WIDTH * GRID_HEIGHT + target.x * GRID_HEIGHT + target.y;
	let step = nextStepCache.get(key);
	if (step === undefined) {
		step = searchNextStepDijkstra(start, target);
		nextStepCache.set(key, step);
	}
	return step;
};

export const MovementUtils = {
	getValidMoves,
	calculateDistance,
	findNextStepDijkstra
};
