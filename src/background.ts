import { api, firefox, openSidebar } from './browser.ts';

if (firefox) {
  api.action.onClicked.addListener(tab => {
    void openSidebar().then(() => api.runtime.sendMessage({ type: 'inspect-tab', tab: tab.id })).catch(() => {});
  });
} else {
  void api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}
