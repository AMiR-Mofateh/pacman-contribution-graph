import { Scenario } from '../../shared/types';
import { generateScenarioContributions } from '../../shared/providers/scenarios';
import { Utils } from '../../shared/utils/utils';
import { Game } from '../core/game';
import { Random } from '../core/random';
import { Store } from '../core/store';
import { MovementUtils } from '../movement/movement-utils';
import { PlayerStyle, StoreType } from '../types';
import { Grid } from '../utils/grid';

const play = async (scenario: Scenario, gameTheme: 'github' | 'github-dark' = 'github'): Promise<StoreType> => {
	const store = JSON.parse(JSON.stringify(Store)) as StoreType;
	store.config = {
		platform: 'scenario',
		username: 'test-user',
		gameTheme,
		scenario,
		githubSettings: { accessToken: '' },
		playerStyle: PlayerStyle.OPPORTUNISTIC,
		svgCallback: () => {},
		gameOverCallback: () => {},
		pointsIncreasedCallback: () => {}
	};
	store.contributions = generateScenarioContributions(scenario).contributions;
	Grid.buildWalls();
	Utils.buildGrid(store);
	Utils.buildMonthLabels(store);
	await Game.startGame(store);
	return store;
};

const walk = (store: StoreType) => store.gameHistory.map((frame) => `${frame.pacman.x},${frame.pacman.y}`).join(' ');
const haunt = (store: StoreType) =>
	store.gameHistory.map((frame) => frame.ghosts.map((ghost) => `${ghost.x},${ghost.y}`).join(' ')).join(' | ');

describe('Pac-Man planner', () => {
	let streaks: StoreType;

	beforeAll(async () => {
		streaks = await play('streaks');
	});

	it('clears the checkerboard board without being caught', async () => {
		const store = await play('checkerboard');

		expect(store.grid.flat().some((cell) => cell.commitsCount > 0)).toBe(false);
		expect(store.gameHistory.some((frame) => frame.pacman.deadRemainingDuration > 0)).toBe(false);
		expect(store.gameHistory.length).toBeLessThan(3000);
	});

	it('clears the streaks board without being caught', () => {
		expect(streaks.grid.flat().some((cell) => cell.commitsCount > 0)).toBe(false);
		expect(streaks.gameHistory.some((frame) => frame.pacman.deadRemainingDuration > 0)).toBe(false);
	});

	it('only takes steps the walls allow', () => {
		let previous = { x: 0, y: 0 };

		for (const frame of streaks.gameHistory) {
			const dx = frame.pacman.x - previous.x;
			const dy = frame.pacman.y - previous.y;
			const allowed = MovementUtils.getValidMoves(previous.x, previous.y).some(([x, y]) => x === dx && y === dy);
			expect(allowed || (dx === 0 && dy === 0)).toBe(true);
			previous = { x: frame.pacman.x, y: frame.pacman.y };
		}
	});

	it('plays the same game for the same calendar, whatever the theme', async () => {
		const dark = await play('streaks', 'github-dark');

		expect(walk(dark)).toBe(walk(streaks));
		expect(haunt(dark)).toBe(haunt(streaks));
	});
});

describe('Pac-Man random numbers', () => {
	it('repeats the same numbers from the same seed', () => {
		Random.seed(1234);
		const first = [Random.next(), Random.next(), Random.next()];
		Random.seed(1234);

		expect([Random.next(), Random.next(), Random.next()]).toEqual(first);
		expect(first.every((value) => value >= 0 && value < 1)).toBe(true);
	});

	it('goes on from a saved state', () => {
		Random.seed(Random.seedFromText('calendar'));
		Random.next();
		const state = Random.getState();
		const expected = [Random.next(), Random.next()];
		Random.setState(state);

		expect([Random.next(), Random.next()]).toEqual(expected);
	});
});
