/**
 * What a chat message is (DB doc, section 6): a plain message (in the lobby,
 * or in a game while no round runs), the explainer's hint, or a guesser's
 * answer.
 */
export const MESSAGE_KINDS = ['lobby', 'explanation', 'answer'] as const;

/** The longest message: a hint or a plain one (game rules, section 6). */
export const MESSAGE_MAX_LENGTH = 1000;
