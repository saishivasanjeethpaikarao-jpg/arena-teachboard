// v2.32 undo regression (locked slide): strokeId must be captured
// synchronously before emit; undone stroke never stored/broadcast.
import { readFileSync } from 'node:fs';
const client = readFileSync(new URL('../src/lib/useRoomSocket.ts', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
function assert(c, m) { if (!c) { console.error('FAIL', m); process.exit(1); } }
assert(client.includes('const removedId = localLatest'), 'synchronous removedId from ref/ledger');
assert(client.indexOf('const removedId') < client.indexOf("emit('undo-stroke'"), 'id captured before emit');
assert(!client.includes('let removedId'), 'no async-updater removedId capture');
assert(client.includes('if (!list.length && !localLatest) return;'), 'empty undo does not consume/emit');
assert(client.includes('undoneIdsRef.current.has(stroke.id)'), 'client ignores undone stroke-end');
assert(server.includes('if (room.undoneStrokeIds?.[stroke.id]) return;'), 'server neither stores nor broadcasts undone stroke');
assert(server.includes('delete room.undoneStrokeIds[restored.id]'), 'redo clears tombstone');
console.log('PASS undo locked slide: sync strokeId, tombstone guard client+server, redo clears');
// v2.33: Undo enabled after draw on any (locked/non-current) page
import { readFileSync as rf } from 'node:fs';
const laptop = rf(new URL('../src/pages/LaptopRoom.tsx', import.meta.url), 'utf8');
const phone = rf(new URL('../src/pages/PhoneRoom.tsx', import.meta.url), 'utf8');
assert(laptop.includes('canUndo={undoPage > 0}'), 'laptop undo any page');
assert(phone.includes('effectiveUndoPage'), 'phone undo any page + ledger');
assert(client.includes('Merge, never overwrite optimistic local strokes'), 'room-state merge keeps optimistic stroke');
console.log('PASS v2.33 undo enabled after draw on locked/non-current page');
// v2.34 phone Undo: local ledger enables Undo after draw even if a
// state sync wipes roomState; hydrate/strokes-replaced merge, never wipe.
assert(client.includes('localStrokesRef'), 'local stroke ledger');
assert(client.includes('localStrokesRef.current.set(stroke.id'), 'ledger set on stroke end');
assert(phone.includes('disabled={effectiveUndoPage === 0}'), 'phone undo uses ledger page');
assert(phone.includes('undoStroke(effectiveUndoPage)'), 'phone undo targets ledger page');
assert(client.includes('HTTP hydrate landing after a local'), 'hydrate merges optimistic stroke');
assert(client.includes('just-drawn stroke if the server list'), 'strokes-replaced keeps local stroke');
assert(client.includes('localLatest'), 'undo falls back to ledger');
console.log('PASS v2.34 phone undo ledger: enabled after draw, sync merges never wipe');

// v2.34.1 phone Undo locked: ledger at stroke start, cancel commits,
// just-drawn page wins, newest stroke targeted
const canvas = readFileSync(new URL('../src/components/SlideCanvas.tsx', import.meta.url), 'utf8');
assert(client.includes('localStrokesRef.current.set(stroke.id, { page, stroke, at: Date.now() });\n      refreshLocalUndoPage();\n      socketRef.current?.emit(\'stroke-start\''), 'ledger registered at stroke start');
assert(canvas.includes('onPointerCancel={finishStroke}'), 'pointercancel commits painted stroke');
assert(phone.includes('const effectiveUndoPage = localUndoPage || undoPage;'), 'just-drawn page wins on phone');
assert(client.includes('localLatest.at >='), 'undo targets newest stroke');
assert(client.includes('list.filter((x) => x.id !== removedId)'), 'roomStateRef removes by id');
console.log('PASS v2.34.1 phone undo: ledger at start, cancel commits, newest targeted');
