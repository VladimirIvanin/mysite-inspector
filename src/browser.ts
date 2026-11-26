declare const FIREFOX: boolean;
declare const browser: typeof chrome & { sidebarAction: { open(): Promise<void> } };
export const firefox = FIREFOX;
export const api = FIREFOX ? browser : chrome;
export function openSidebar() {
  return browser.sidebarAction.open();
}
