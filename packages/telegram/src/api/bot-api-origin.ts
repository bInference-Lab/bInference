/**
 * The origin of Telegram's Bot API, which holds the bot's long polls. The composition root names
 * it to the outbound HTTP as a long-poll origin, so its requests never share a connection whose
 * path went dead.
 */
export const botApiOrigin = "https://api.telegram.org";
