/** @type {import('next').NextConfig} */
const nextConfig = {
  // @mas/knowledge-content reads its JSON files from disk next to its own sources; keep it out of
  // the server bundle so those paths resolve at runtime.
  serverExternalPackages: ['@mas/knowledge-content'],
  // Diary media (D03-07) go through a server action: up to 25 MB for a short video.
  experimental: { serverActions: { bodySizeLimit: '26mb' } },
};

export default nextConfig;
