import { getWallsVersion, GRID_HEIGHT, GRID_WIDTH } from '../core/constants';
import { Random } from '../core/random';
import { Rules } from '../core/rules';
import { Ghost, Pacman, Point2d, StoreType } from '../types';
import { GhostModeState, GhostsMovement } from './ghosts-movement';
import { MovementUtils } from './movement-utils';

/*
 * Pac-Man's planner.
 *
 * The ghosts follow fixed rules and the game's random numbers come from a seed, so what the ghosts
 * will answer to any move of Pac-Man can be worked out beforehand. Pac-Man does exactly that. He
 * follows a short tour through the dots and, every few frames, plays the most promising lines of
 * play forward on copies of the game, with the real rules and the ghosts' real answers, then walks
 * the start of the best line on which no ghost gets him. If no line survives, the last stretch is
 * taken back and another one is tried. The result is a game in which he eats every dot and is never
 * caught, whenever such a game can be found; where it cannot, he at least stays alive as long as
 * there is a way to.
 */

const CELLS = GRID_WIDTH * GRID_HEIGHT;
const STEP_X = [1, 0, -1, 0];
const STEP_Y = [0, 1, 0, -1];
const HEADINGS = ['right', 'down', 'left', 'up'] as const;

type Settings = {
	lookahead: number; // frames Pac-Man plays forward before he commits to the first few
	keep: number; // lines of play followed side by side while looking ahead
	commit: number; // frames of the best line that are played before looking ahead again
	closeCost: number; // what a frame with a ghost right next to him costs, a dot being worth 1e6
};

const USUAL: Settings = { lookahead: 16, keep: 32, commit: 4, closeCost: 2.5e6 };
/* Tried one after the other when the usual way finds no game that clears the board without a death. */
const OTHER_WAYS: Settings[] = [
	{ lookahead: 24, keep: 24, commit: 3, closeCost: 2.5e6 }, // further ahead
	{ lookahead: 16, keep: 64, commit: 2, closeCost: 0 } // more lines, and no qualms about ghosts close by
];

const STALL = 40; // frames without a dot after which Pac-Man goes for another dot first
const POWER_LEVEL = 4; // the level of a cell that works as a power pellet
const FIRST_EFFORT = 1_200_000; // simulated frames one attempt at a whole game may cost
const LATER_EFFORT = 400_000; // the same for a plan made in the middle of a game
const TOTAL_EFFORT = 12_000_000; // what all the plans of one game may cost before he plans cheaply
const TIRED_EFFORT = 20_000; // a cheap plan
const SEEDS = 4; // games tried from the start, each with other random numbers; the best one is played

const LEVELS: Record<string, number> = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

/* ---------- the maze: what the walls allow, and how far it is from anywhere to anywhere ---------- */

type Maze = { version: number; exits: number[][]; distance: Int16Array };

let knownMaze: Maze | undefined;

const getMaze = (): Maze => {
	if (knownMaze && knownMaze.version === getWallsVersion()) return knownMaze;

	const exits: number[][] = [];
	for (let x = 0; x < GRID_WIDTH; x++) {
		for (let y = 0; y < GRID_HEIGHT; y++) {
			exits.push(MovementUtils.getValidMoves(x, y).map(([dx, dy]) => (dx > 0 ? 0 : dy > 0 ? 1 : dx < 0 ? 2 : 3)));
		}
	}

	const distance = new Int16Array(CELLS * CELLS).fill(-1);
	for (let start = 0; start < CELLS; start++) {
		const queue = [start];
		distance[start * CELLS + start] = 0;
		for (let head = 0; head < queue.length; head++) {
			const cell = queue[head];
			for (const heading of exits[cell]) {
				const neighbour = cell + STEP_X[heading] * GRID_HEIGHT + STEP_Y[heading];
				if (distance[start * CELLS + neighbour] < 0) {
					distance[start * CELLS + neighbour] = distance[start * CELLS + cell] + 1;
					queue.push(neighbour);
				}
			}
		}
	}

	knownMaze = { version: getWallsVersion(), exits, distance };
	return knownMaze;
};

/* ---------- a copy of the game that can be played forward ---------- */

type Sim = {
	pacman: Pacman;
	ghosts: Ghost[];
	mode: GhostModeState;
	rng: number;
	eaten: Uint8Array; // 1 for every dot that is gone on this line of play
	left: number; // dots still on the board
	mark: number; // tells apart lines that have eaten different dots
};

type Table = {
	settings: Settings;
	maze: Maze;
	level: Uint8Array; // the level of the dot on each cell when the plan was made, 0 for none
	shell: StoreType; // a stand-in for the game, handed to the rules with a copy's Pac-Man and ghosts
	effort: number; // frames simulated so far
};

const MARKS = new Int32Array(CELLS);
for (let cell = 0, value = 0x2545f491; cell < CELLS; cell++) {
	value ^= value << 13;
	value ^= value >>> 17;
	value ^= value << 5;
	MARKS[cell] = value;
}

const cellOf = (sim: Sim) => sim.pacman.x * GRID_HEIGHT + sim.pacman.y;

/** Everything about a position that decides how the game goes on, as text. */
const describe = (pacman: Pacman, ghosts: Ghost[], mode: GhostModeState, rng: number): string => {
	let text = `${pacman.x},${pacman.y}${pacman.direction[0]}${pacman.powerupRemainingDuration}${mode.mode[0]}${mode.timer},${rng}`;
	for (const ghost of ghosts) {
		text +=
			`|${ghost.x},${ghost.y},${ghost.subX ?? 0},${ghost.subY ?? 0}${ghost.direction[0]}${ghost.name[0]}` +
			`${ghost.originalName ? ghost.originalName[0] : '-'}${ghost.scared ? 1 : 0}${ghost.inHouse ? 1 : 0}` +
			`${ghost.justReleasedFromHouse ? 1 : 0},${ghost.respawnCounter},${ghost.freezeCounter}`;
		if (ghost.scared && ghost.target) text += `>${ghost.target.x},${ghost.target.y}`;
	}
	return text;
};

/**
 * The game one frame later, Pac-Man stepping in `heading`: his move, the dot he may eat, the
 * ghosts' answer, and the start of the frame after. null when a ghost gets him.
 */
const step = (table: Table, from: Sim, heading: number): Sim | null => {
	table.effort++;
	const pacman: Pacman = { ...from.pacman };
	const ghosts: Ghost[] = [];
	for (const ghost of from.ghosts) ghosts.push({ ...ghost });

	pacman.x += STEP_X[heading];
	pacman.y += STEP_Y[heading];
	pacman.direction = HEADINGS[heading];

	const store = table.shell;
	store.pacman = pacman;
	store.ghosts = ghosts;

	let { eaten, left, mark } = from;
	const cell = pacman.x * GRID_HEIGHT + pacman.y;
	if (table.level[cell] && !eaten[cell]) {
		eaten = eaten.slice();
		eaten[cell] = 1;
		left--;
		mark ^= MARKS[cell];
		if (table.level[cell] === POWER_LEVEL) Rules.activatePowerUp(store);
	}

	GhostsMovement.setModeState(from.mode);
	Random.setState(from.rng);
	Rules.resolveFrame(store);
	if (pacman.deadRemainingDuration) return null;
	if (left > 0) Rules.beginFrame(store);

	return { pacman, ghosts: store.ghosts, mode: GhostsMovement.getModeState(), rng: Random.getState(), eaten, left, mark };
};

/* ---------- the tour: an order in which to visit the dots ---------- */

/** Nearest dot first, then 2-opt: turn a stretch of the walk around whenever that makes it shorter. */
const planTour = (maze: Maze, start: number, dots: number[]): number[] => {
	const far = (a: number, b: number) => maze.distance[a * CELLS + b];
	const todo = dots.slice();
	const route = [start];
	while (todo.length > 0) {
		const here = route[route.length - 1];
		let pick = 0;
		for (let i = 1; i < todo.length; i++) {
			if (far(here, todo[i]) < far(here, todo[pick])) pick = i;
		}
		route.push(todo[pick]);
		todo.splice(pick, 1);
	}

	const count = route.length;
	for (let pass = 0; pass < 2 + Math.floor(4000 / (count + 20)); pass++) {
		let improved = false;
		for (let i = 1; i < count - 1; i++) {
			for (let j = i + 1; j < count; j++) {
				let gain = far(route[i - 1], route[i]) - far(route[i - 1], route[j]);
				if (j + 1 < count) gain += far(route[j], route[j + 1]) - far(route[i], route[j + 1]);
				if (gain > 0) {
					for (let low = i, high = j; low < high; low++, high--) {
						const swap = route[low];
						route[low] = route[high];
						route[high] = swap;
					}
					improved = true;
				}
			}
		}
		if (!improved) break;
	}
	return route.slice(1);
};

const dotsLeft = (table: Table, sim: Sim): number[] => {
	const dots: number[] = [];
	for (let cell = 0; cell < CELLS; cell++) {
		if (table.level[cell] && !sim.eaten[cell]) dots.push(cell);
	}
	return dots;
};

/**
 * Where to eat first when the next dot of the tour stays out of reach: a power pellet if one is
 * left (it turns the tables on the ghosts), else a dot that is close to him and far from them.
 */
const pickDetour = (table: Table, sim: Sim, dots: number[]): number => {
	const far = (a: number, b: number) => table.maze.distance[a * CELLS + b];
	const here = cellOf(sim);
	const threats = sim.ghosts.filter((ghost) => ghost.name !== 'eyes' && !ghost.scared).map((ghost) => ghost.x * GRID_HEIGHT + ghost.y);
	const pellets = dots.filter((cell) => table.level[cell] === POWER_LEVEL);
	let best = -1;
	let bestAppeal = -Infinity;
	for (const cell of pellets.length > 0 ? pellets : dots) {
		let clear = 12;
		for (const threat of threats) clear = Math.min(clear, far(threat, cell));
		const appeal = clear - 0.5 * far(here, cell);
		if (appeal > bestAppeal) {
			bestAppeal = appeal;
			best = cell;
		}
	}
	return best;
};

/* ---------- looking ahead ---------- */

type Line = { sim: Sim; parent: Line | null; heading: number; gained: number; close: number; turns: number; score: number };

/** Is a ghost that can catch him right next to Pac-Man? Their pictures touch when it is. */
const isClose = (table: Table, sim: Sim): boolean => {
	const here = cellOf(sim);
	for (const ghost of sim.ghosts) {
		if (ghost.name === 'eyes' || ghost.scared) continue;
		if (table.maze.distance[here * CELLS + ghost.x * GRID_HEIGHT + ghost.y] <= 1) return true;
	}
	return false;
};

const headingsOf = (line: Line): number[] => {
	const headings: number[] = [];
	for (let at: Line | null = line; at && at.parent; at = at.parent) headings.push(at.heading);
	return headings.reverse();
};

/**
 * Follow the most promising lines of play side by side for a number of frames and return them, best
 * first. A line is better the more it eats and the less often a ghost comes right next to him,
 * then the closer it ends to the next dot of the tour, then the fewer turns it takes. Every frame
 * is played with the real rules, so a line that is returned is one Pac-Man can really walk. Empty
 * when a ghost gets him on every line.
 */
const lookAhead = (table: Table, root: Sim, tour: number[], facing: number): Line[] => {
	const { maze, settings } = table;
	const goals: number[] = [];
	for (const cell of tour) {
		if (!root.eaten[cell]) {
			goals.push(cell);
			if (goals.length >= settings.lookahead + 2) break;
		}
	}

	let lines: Line[] = [{ sim: root, parent: null, heading: facing, gained: 0, close: 0, turns: 0, score: 0 }];
	for (let depth = 0; depth < settings.lookahead; depth++) {
		const grown = new Map<string, Line>();
		for (const line of lines) {
			const from = line.sim;
			for (const heading of maze.exits[cellOf(from)]) {
				const after = step(table, from, heading);
				if (!after) continue;
				const caught = (after.pacman.ghostsEaten ?? 0) - (from.pacman.ghostsEaten ?? 0);
				const gained = line.gained + (from.left - after.left) + caught;
				const turns = line.turns + (heading !== line.heading ? 1 : 0);
				let toGoal = 0;
				for (const goal of goals) {
					if (!after.eaten[goal]) {
						toGoal = maze.distance[cellOf(after) * CELLS + goal];
						break;
					}
				}
				const close = line.close + (isClose(table, after) ? 1 : 0);
				const score = -gained * 1e6 + close * settings.closeCost + toGoal * 1e2 + turns;
				const grownLine: Line = { sim: after, parent: line, heading, gained, close, turns, score };
				if (after.left === 0) return [grownLine]; // this line clears the board
				const key = `${describe(after.pacman, after.ghosts, after.mode, after.rng)}#${after.mark}`;
				const known = grown.get(key);
				if (!known || grownLine.score < known.score) grown.set(key, grownLine);
			}
		}
		if (grown.size === 0) return [];
		lines = Array.from(grown.values())
			.sort((a, b) => a.score - b.score)
			.slice(0, settings.keep);
	}
	return lines;
};

/** The longest Pac-Man can stay alive from here when no line survives the whole look-ahead. */
const lastStand = (table: Table, root: Sim): number[] => {
	const { maze, settings } = table;
	let lines: Line[] = [{ sim: root, parent: null, heading: 0, gained: 0, close: 0, turns: 0, score: 0 }];
	let cornered = false;
	for (let depth = 0; depth < settings.lookahead; depth++) {
		const grown = new Map<string, Line>();
		for (const line of lines) {
			for (const heading of maze.exits[cellOf(line.sim)]) {
				const after = step(table, line.sim, heading);
				if (!after) continue;
				const gained = line.gained + (line.sim.left - after.left);
				const key = `${describe(after.pacman, after.ghosts, after.mode, after.rng)}#${after.mark}`;
				if (!grown.has(key)) grown.set(key, { sim: after, parent: line, heading, gained, close: 0, turns: 0, score: -gained });
			}
		}
		if (grown.size === 0) {
			cornered = true;
			break;
		}
		lines = Array.from(grown.values())
			.sort((a, b) => a.score - b.score)
			.slice(0, settings.keep);
	}
	const headings = headingsOf(lines[0]);
	if (cornered) {
		// one more step, for the frame in which nothing saves him any more
		const exits = maze.exits[cellOf(lines[0].sim)];
		if (exits.length > 0) headings.push(exits[0]);
	}
	return headings;
};

/* ---------- a whole game ---------- */

type Stretch = { before: Sim; headings: number[]; idle: number; ruledOut: Set<string>; tour: number[] };
type Outcome = { headings: number[]; finished: boolean; left: number; ghostsEaten: number };

/**
 * Pac-Man's moves from `root` on: stretch after stretch, each the start of the best line the
 * look-ahead finds, and back again when a stretch turns out to lead nowhere.
 */
const planGame = (table: Table, root: Sim, effortLimit: number): Outcome => {
	const { maze, settings } = table;
	const stop = table.effort + effortLimit;
	const played: Stretch[] = [];
	let sim = root;
	let tour = planTour(maze, cellOf(root), dotsLeft(table, root));
	let ruledOut = new Set<string>();
	let idle = 0;
	let furthest = { left: root.left, headings: [] as number[], ghostsEaten: root.pacman.ghostsEaten ?? 0 };

	while (sim.left > 0 && table.effort < stop) {
		if (idle >= STALL) {
			// the dot he is after stays guarded: begin the tour somewhere else
			const dots = dotsLeft(table, sim);
			const first = pickDetour(table, sim, dots);
			tour = [first].concat(
				planTour(
					maze,
					first,
					dots.filter((cell) => cell !== first)
				)
			);
			idle = 0;
		}

		const facing = Math.max(0, HEADINGS.indexOf(sim.pacman.direction));
		const lines = lookAhead(table, sim, tour, facing);
		let opening: number[] | undefined;
		for (const line of lines) {
			const start = headingsOf(line).slice(0, settings.commit);
			if (!ruledOut.has(start.join(''))) {
				opening = start;
				break;
			}
		}

		if (!opening) {
			// no way on from here: take the last stretch back and rule it out
			const last = played.pop();
			if (!last) break;
			sim = last.before;
			idle = last.idle;
			tour = last.tour;
			ruledOut = last.ruledOut;
			ruledOut.add(last.headings.join(''));
			continue;
		}

		const before = sim;
		const headings: number[] = [];
		for (const heading of opening) {
			const after = step(table, sim, heading);
			if (!after) break; // cannot happen: the look-ahead has just played this line
			headings.push(heading);
			sim = after;
			if (sim.left === 0) break;
		}
		played.push({ before, headings, idle, ruledOut, tour });
		ruledOut = new Set<string>();
		idle = sim.left < before.left ? 0 : idle + headings.length;

		if (sim.left < furthest.left) {
			furthest = {
				left: sim.left,
				headings: played.reduce<number[]>((all, stretch) => all.concat(stretch.headings), []),
				ghostsEaten: sim.pacman.ghostsEaten ?? 0
			};
		}
	}

	if (sim.left === 0) {
		return { headings: furthest.headings, finished: true, left: 0, ghostsEaten: furthest.ghostsEaten };
	}
	if (played.length > 0) {
		// out of time in the middle of the search: go on from where it stands, which is not known to be a trap
		const headings = played.reduce<number[]>((all, stretch) => all.concat(stretch.headings), []);
		return { headings, finished: false, left: sim.left, ghostsEaten: sim.pacman.ghostsEaten ?? 0 };
	}
	if (furthest.headings.length > 0) {
		// every way tried ends badly: take the one on which he eats the most before it does
		return { headings: furthest.headings, finished: false, left: furthest.left, ghostsEaten: furthest.ghostsEaten };
	}
	// not a single safe stretch from here: stay alive as long as there is a way to
	return { headings: lastStand(table, root), finished: false, left: root.left, ghostsEaten: root.pacman.ghostsEaten ?? 0 };
};

/* ---------- the plan of a running game ---------- */

type Plan = { headings: number[]; expected: string[]; cursor: number };

const plans = new WeakMap<StoreType, Plan>();
const spentOn = new WeakMap<StoreType, number>();

/* The light and the dark picture are two runs of the same game: the second one reuses the plan. */
let lastGame: { key: string; seed: number; headings: number[] } | undefined;

const readTable = (store: StoreType): Table => {
	const level = new Uint8Array(CELLS);
	for (let x = 0; x < GRID_WIDTH; x++) {
		for (let y = 0; y < GRID_HEIGHT; y++) {
			level[x * GRID_HEIGHT + y] = LEVELS[store.grid[x]?.[y]?.level ?? 'NONE'] ?? 0;
		}
	}
	const shell = { pacman: store.pacman, ghosts: store.ghosts, grid: store.grid, config: store.config } as StoreType;
	return { settings: USUAL, maze: getMaze(), level, shell, effort: 0 };
};

const readSim = (table: Table, store: StoreType, mode: GhostModeState, rng: number): Sim => {
	let left = 0;
	for (let cell = 0; cell < CELLS; cell++) {
		if (table.level[cell]) left++;
	}
	return {
		pacman: { ...store.pacman },
		ghosts: store.ghosts.map((ghost) => ({ ...ghost })),
		mode,
		rng,
		eaten: new Uint8Array(CELLS),
		left,
		mark: 0
	};
};

/** What the game looks like before each of the planned moves; the plan is cut where a ghost gets him. */
const rehearse = (table: Table, root: Sim, headings: number[]): Plan => {
	const expected: string[] = [];
	const safe: number[] = [];
	let sim: Sim | null = root;
	for (const heading of headings) {
		expected.push(describe(sim.pacman, sim.ghosts, sim.mode, sim.rng));
		safe.push(heading);
		sim = step(table, sim, heading);
		if (!sim) break;
	}
	return { headings: safe, expected, cursor: 0 };
};

const makePlan = (store: StoreType): Plan | null => {
	const realMode = GhostsMovement.getModeState();
	const realRng = Random.getState();
	let chosenRng = realRng;
	try {
		const table = readTable(store);
		const opening = store.frameCount === 1 && store.gameHistory.length === 0;
		const key = `${Array.from(table.level).join('')}@${describe(store.pacman, store.ghosts, realMode, 0)}`;

		if (opening && lastGame && lastGame.key === key) {
			chosenRng = lastGame.seed;
			return rehearse(table, readSim(table, store, realMode, chosenRng), lastGame.headings);
		}

		// At the start of a game its random numbers can still be chosen, so a few seeds are tried and
		// the best game is played. In the middle of a game they are what they are.
		const hasPellets = table.level.some((value) => value === POWER_LEVEL);
		const seeds: number[] = [];
		for (let attempt = 0; attempt < (opening && hasPellets ? SEEDS : 1); attempt++) {
			seeds.push((realRng + attempt * 0x9e3779b1) >>> 0);
		}

		// A game that was planned over and over is in trouble anyway: from then on plans are made cheaply.
		const spent = spentOn.get(store) ?? 0;
		const tired = spent > TOTAL_EFFORT;
		const effort = tired ? TIRED_EFFORT : opening ? FIRST_EFFORT : LATER_EFFORT;

		// The best game clears the board, then is the shortest, a ghost eaten being worth a few frames;
		// of the games that do not clear it, the one that leaves the fewest dots.
		let best: { outcome: Outcome; seed: number; worth: number } | undefined;
		for (const settings of tired ? [USUAL] : [USUAL, ...OTHER_WAYS]) {
			table.settings = settings;
			for (const seed of seeds) {
				const outcome = planGame(table, readSim(table, store, realMode, seed), effort);
				const worth = outcome.finished ? outcome.headings.length - 6 * outcome.ghostsEaten : 1e6 + outcome.left;
				if (!best || worth < best.worth) best = { outcome, seed, worth };
			}
			if (best && best.outcome.finished) break; // the other ways are for when the usual one fails
		}
		spentOn.set(store, spent + table.effort);
		if (!best) return null;

		chosenRng = best.seed;
		if (opening && best.outcome.finished) lastGame = { key, seed: best.seed, headings: best.outcome.headings };
		return rehearse(table, readSim(table, store, realMode, chosenRng), best.outcome.headings);
	} finally {
		GhostsMovement.setModeState(realMode);
		Random.setState(chosenRng);
	}
};

/**
 * Pac-Man's next cell in the game of `store`, or null when there is no plan to follow (the caller
 * then falls back on the simple heuristic). A plan is followed for as long as the game is exactly
 * where the plan expects it to be; otherwise a new one is made from where the game really is.
 */
const nextCell = (store: StoreType): Point2d | null => {
	let plan = plans.get(store);
	const now = describe(store.pacman, store.ghosts, GhostsMovement.getModeState(), Random.getState());
	if (!plan || plan.cursor >= plan.headings.length || plan.expected[plan.cursor] !== now) {
		if (plan && plan.cursor < plan.headings.length) {
			// should not happen: the planner plays by the very rules of the game
			console.warn(`Pac-Man planner: the game left the plan at frame ${store.frameCount}, planning again`);
		}
		plan = makePlan(store) ?? undefined;
		if (!plan || plan.headings.length === 0) {
			plans.delete(store);
			return null;
		}
		plans.set(store, plan);
	}
	const heading = plan.headings[plan.cursor++];
	return { x: store.pacman.x + STEP_X[heading], y: store.pacman.y + STEP_Y[heading] };
};

export const PacmanPlanner = {
	nextCell
};
