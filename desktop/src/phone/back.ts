/** The phone's Back closes what is on top instead of the app.
 *
 *  Android hands Back to the page's history while there is any, so there is one
 *  entry per open layer. Entries carry nothing, only their number counts: one
 *  layer closing as another opens changes nothing. */
import { useEffect, useRef } from 'react';
import { dialogs } from '@pd/ui';
import { canHost } from '../lib/platform';

interface Layer { close: () => void }
const layers: Layer[] = [];
let entries = 0;
let going = false;
let planned = false;

function settle() {
  planned = false;
  if (going) return;
  while (entries < layers.length) { history.pushState(null, ''); entries++; }
  if (entries > layers.length) {
    going = true;
    history.go(layers.length - entries);
    entries = layers.length;
  }
}
/** After the whole update: layers open and close in the same one. A layer that
 *  would not close gets its entry back here. */
function plan() {
  if (planned) return;
  planned = true;
  setTimeout(settle, 30);
}

if (!canHost) {
  window.addEventListener('popstate', () => {
    if (going) { going = false; plan(); return; }
    entries = Math.max(0, entries - 1);
    layers[layers.length - 1]?.close();
    plan();
  });
}

/** Returns what takes the layer away when it closed by itself. */
function openLayer(close: () => void): () => void {
  const layer = { close };
  layers.push(layer);
  plan();
  return () => {
    const i = layers.indexOf(layer);
    if (i >= 0) layers.splice(i, 1);
    plan();
  };
}
if (!canHost) dialogs.onOpen = openLayer;

export function useBack(open: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => (!canHost && open ? openLayer(() => latest.current()) : undefined), [open]);
}
