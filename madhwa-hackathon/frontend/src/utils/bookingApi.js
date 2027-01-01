import { auth } from '../firebase/config';
import { api, apiEnabled } from './api';
import { bookingClient } from './bookingClient.js';
import { cacheDocument, deleteCachedDocument, getCachedDocument } from './indexedDbCache';

export const bookingApiEnabled = apiEnabled('BOOKINGS');
export const bookings = bookingClient(api, {
  get: getCachedDocument, put: cacheDocument, remove: deleteCachedDocument
}, () => auth.currentUser?.uid);
