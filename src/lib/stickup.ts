/**
 * StickUp, the whiteboard of the suite (STICKUP_URL). A board pasted in a ticket, or the link
 * StickUp writes in the tickets it makes from notes ("Depuis le tableau « … » de StickUp"), is shown
 * with its preview. The preview comes straight from StickUp, with the StickUp session of the person
 * looking (same site, *.postmelo.ch): someone who may not see the board sees a plain link.
 */

/** The ids of the StickUp boards linked in this text, in order, without doubles. */
export function boardIds(text: string, base: string): string[] {
  const root = base.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/\S+$/.test(root)) return [];
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = [...text.matchAll(new RegExp(`${escaped}/b/([A-Za-z0-9_-]{4,64})`, "g"))].map((m) => m[1]);
  return [...new Set(found)].slice(0, 6);
}

export const boardUrl = (base: string, id: string) => `${base.replace(/\/+$/, "")}/b/${id}`;
export const boardPreviewUrl = (base: string, id: string) => `${base.replace(/\/+$/, "")}/api/boards/${id}/preview`;
