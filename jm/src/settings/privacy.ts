import { readStorage, writeStorage, removeStorage } from "../utils/storage";

export const privateMode = () => readStorage("jm_private") === "1";
let transient = "";
export function prefill(query: string) {
  if (privateMode()) transient = query;
  else writeStorage("jm_search_prefill", query);
}
export function takeQuery() {
  const value = privateMode() ? transient : readStorage("jm_search_prefill") || "";
  transient = "";
  removeStorage("jm_search_prefill");
  return value;
}
