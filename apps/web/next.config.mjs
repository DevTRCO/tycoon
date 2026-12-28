/** @type {import('next').NextConfig} */
const nextConfig = {
  // The engine is shipped as TypeScript source inside the monorepo.
  transpilePackages: ['@tycoon/engine'],
};

export default nextConfig;
