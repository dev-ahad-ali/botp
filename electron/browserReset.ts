import { reapplyBrowserEnvironment } from './browserEnvironment';
import * as freeBrowser from './freeBrowserView';
import * as serviceView from './serviceView';
import * as tempView from './tempMailView';

/**
 * Recreates every embedded view in a brand-new in-memory browser session and
 * loads their base URLs. Only the views that were visible are re-attached,
 * but all of them are loaded so the next run starts from a clean state.
 */
export async function resetBrowserViews() {
  const hadService = serviceView.isAttached();
  const hadTemp = tempView.isAttached();
  const hadFree = freeBrowser.isAttached();

  await Promise.all([
    serviceView.resetSession(),
    tempView.resetSession(),
    freeBrowser.resetSession(),
  ]);

  const serviceUrl = serviceView.getStartUrl();
  const tempUrl = tempView.getHomeUrl();
  if (serviceUrl) await serviceView.openSite(serviceUrl);
  if (tempUrl) await tempView.openSite(tempUrl);
  await freeBrowser.openSite(freeBrowser.getHomeUrl());

  if (hadService && serviceUrl) await serviceView.attach(serviceUrl);
  if (hadTemp && tempUrl) await tempView.attach(tempUrl);
  if (hadFree) await freeBrowser.attach(freeBrowser.getHomeUrl());

  // New views mean new WebContents and a new shared session; restore the last
  // country-specific timezone/locale/geolocation/proxy environment here.
  await reapplyBrowserEnvironment();
}
