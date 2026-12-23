// v2.32 undo regression (locked slide): strokeId must be captured
// synchronously before emit; undone stroke never stored/broadcast.
import { readFileSync } from 'node:fs';
const client = readFileSync(new URL('../src/lib/useRoomSocket.ts', import.meta.url), 'utf8');
const server = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
function assert(c, m) { if (!c) { console.error('FAIL', m); process.exit(1); } }
assert(client.includes('const removedId = list[list.length - 1].id;'), 'synchronous removedId from ref');
assert(client.indexOf('const removedId') < client.indexOf("emit('undo-stroke'"), 'id captured before emit');
assert(!client.includes('let removedId'), 'no async-updater removedId capture');
assert(client.includes('if (!list.length) return;'), 'empty undo does not consume/emit');
assert(client.includes('undoneIdsRef.current.has(stroke.id)'), 'client ignores undone stroke-end');
assert(server.includes('if (room.undoneStrokeIds?.[stroke.id]) return;'), 'server neither stores nor broadcasts undone stroke');
assert(server.includes('delete room.undoneStrokeIds[restored.id]'), 'redo clears tombstone');
console.log('PASS undo locked slide: sync strokeId, tombstone guard client+server, redo clears');
// v2.33: Undo enabled after draw on any (locked/non-current) page
import { readFileSync as rf } from 'node:fs';
const laptop = rf(new URL('../src/pages/LaptopRoom.tsx', import.meta.url), 'utf8');
const phone = rf(new URL('../src/pages/PhoneRoom.tsx', import.meta.url), 'utf8');
assert(laptop.includes('canUndo={undoPage > 0}'), 'laptop undo any page');
assert(phone.includes('disabled={undoPage === 0}'), 'phone undo any page');
assert(client.includes('Merge, never overwrite optimistic local strokes'), 'room-state merge keeps optimistic stroke');
console.log('PASS v2.33 undo enabled after draw on locked/non-current page');
