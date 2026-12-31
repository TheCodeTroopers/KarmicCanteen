import { auth } from '../firebase/config';
import { apiOrigin, createClient, isApiEnabled, ApiError } from './apiClient.js';

export const apiEnabled = feature => isApiEnabled(import.meta.env, feature);
export const getAdminApiBaseUrl = () => apiOrigin(import.meta.env);
export const request = createClient(auth, getAdminApiBaseUrl());

export async function api(path, options) {
  const response = await request('/api/v1' + path, options);
  if (response.success !== true || !Object.hasOwn(response, 'data')) {
    throw new ApiError('invalid-response', 'The backend returned an unexpected response.');
  }
  return response.data;
}
