/** @type {import('next').NextConfig} */
const nextConfig = {
  // @mas/knowledge-content reads its JSON files from disk next to its own sources; keep it out of
  // the server bundle so those paths resolve at runtime.
  serverExternalPackages: ['@mas/knowledge-content'],
};

export default nextConfig;
