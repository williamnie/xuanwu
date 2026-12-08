import {
  handoffRouteFromHash
} from '../handoffPageModel.js';

export function recentDeliveryDetailRoute(item) {
  const route = handoffRouteFromHash(item?.links?.view);
  return route?.handoffId === item?.id ? route : null;
}
