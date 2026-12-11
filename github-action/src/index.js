import * as core from '@actions/core';
import * as fs from 'fs';
import { ARCADE_GAMES, ArcadeRenderer } from 'pacman-contribution-graph';
import * as path from 'path';

// This fork plays Pac-Man with a planner of its own, so its games are not sent to the leaderboard
// of the original project, and it does not report who runs it either.

const generateSvg = async (game, userName, githubToken, theme, playerStyle, showMonthLabels) => {
	return new Promise((resolve, reject) => {
		let generatedSvg = '';
		let gameStats = null;
		const renderer = new ArcadeRenderer({
			game,
			platform: 'github',
			username: userName,
			gameTheme: theme,
			playerStyle,
			showMonthLabels,
			githubSettings: {
				accessToken: githubToken
			},
			svgCallback: (svg) => {
				generatedSvg = svg;
			},
			gameStatsCallback: (stats) => {
				gameStats = stats;
			},
			gameOverCallback: () => {
				resolve({ svg: generatedSvg, stats: gameStats });
			},
			pointsIncreasedCallback: () => {}
		});
		renderer.start().catch(reject);
	});
};

(async () => {
	try {
		const userName = core.getInput('github_user_name');
		const githubToken = core.getInput('github_token');
		const playerStyle = core.getInput('player_style') || 'opportunistic';
		const gamesInput = core.getInput('games') || 'pacman';
		const showMonthLabels = !core.getBooleanInput('hide_month_labels');

		// Parse comma-separated games list, trim whitespace, deduplicate
		const games = [
			...new Set(
				gamesInput
					.split(',')
					.map((g) => g.trim().toLowerCase())
					.filter(Boolean)
			)
		];
		for (const game of games) {
			if (!ARCADE_GAMES.includes(game)) {
				core.warning(`Unknown game "${game}" — skipping. Valid values: ${ARCADE_GAMES.join(', ')}`);
			}
		}
		const selectedGames = games.filter((g) => ARCADE_GAMES.includes(g));
		if (selectedGames.length === 0) {
			core.setFailed(`No valid games specified. Valid values: ${ARCADE_GAMES.join(', ')}`);
			return;
		}

		const allStats = [];

		for (const game of selectedGames) {
			const prefix = `${game}-contribution-graph`;

			const lightResult = await generateSvg(game, userName, githubToken, 'github', playerStyle, showMonthLabels);
			const lightFile = `dist/${prefix}.svg`;
			console.log(`💾 writing to ${lightFile}`);
			fs.mkdirSync(path.dirname(lightFile), { recursive: true });
			fs.writeFileSync(lightFile, lightResult.svg);

			const darkResult = await generateSvg(game, userName, githubToken, 'github-dark', playerStyle, showMonthLabels);
			const darkFile = `dist/${prefix}-dark.svg`;
			console.log(`💾 writing to ${darkFile}`);
			fs.mkdirSync(path.dirname(darkFile), { recursive: true });
			fs.writeFileSync(darkFile, darkResult.svg);

			if (lightResult.stats) allStats.push({ ...lightResult.stats, game, theme: 'light' });
			if (darkResult.stats) allStats.push({ ...darkResult.stats, game, theme: 'dark' });
		}

		for (const stats of allStats) {
			console.log(`🎮 ${stats.game} (${stats.theme}): ${stats.steps} steps, ${stats.ghostsEaten ?? 0} ghosts eaten`);
		}
	} catch (e) {
		core.setFailed(`Action failed with "${e.message}"`);
	}
})();
