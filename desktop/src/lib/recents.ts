import { makeRecents } from '@pd/machines';

/** The IDs this app connected to lately. */
const recents = makeRecents(() => localStorage, 'pd_recent_connections');

export const getRecents = recents.get;
export const addRecent = recents.add;
export const clearRecents = recents.clear;
