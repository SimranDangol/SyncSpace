/**
 * Required public environment for the web app. There are no localhost
 * fallbacks: set these in web/.env.local, in Vercel
 * project settings for production builds, and the app fails loudly here
 * instead of silently talking to the wrong server.
 */
const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim().replace(/\/+$/, "");
if (!apiUrl) {
  throw new Error(
    "NEXT_PUBLIC_API_URL is not set. Create web/.env.local with NEXT_PUBLIC_API_URL and NEXT_PUBLIC_WS_URL set before building or running the web app.",
  );
}

const collaborationUrl = process.env.NEXT_PUBLIC_WS_URL?.trim();
if (!collaborationUrl) {
  throw new Error(
    "NEXT_PUBLIC_WS_URL is not set. Create web/.env.local with NEXT_PUBLIC_API_URL and NEXT_PUBLIC_WS_URL set before building or running the web app.",
  );
}

export const API_URL = apiUrl;
export const COLLABORATION_URL = collaborationUrl;
