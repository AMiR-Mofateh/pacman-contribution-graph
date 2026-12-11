/**
 * The random numbers of the Pac-Man game.
 *
 * They are seeded from the contribution calendar, so the same calendar always gives the same game
 * (and the light and the dark picture show the same one). Their state can be read and put back,
 * which lets Pac-Man play a few frames ahead and see exactly what the ghosts will do.
 */
let state = 0x9e3779b9;

const seed = (value: number) => {
	state = value >>> 0;
};

/** mulberry32: a number in [0, 1), like Math.random(). */
const next = (): number => {
	state = (state + 0x6d2b79f5) >>> 0;
	let mixed = state;
	mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
	return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

const getState = (): number => state;

const setState = (value: number) => {
	state = value >>> 0;
};

/** A seed from any text (FNV-1a). */
const seedFromText = (text: string): number => {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
};

export const Random = {
	seed,
	next,
	getState,
	setState,
	seedFromText
};
