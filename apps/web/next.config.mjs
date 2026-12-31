/** @type {import('next').NextConfig} */
const nextConfig = {
  // Workspace packages are shipped as TypeScript source.
  transpilePackages: ['@tycoon/engine', '@tycoon/holdem', '@tycoon/protocol', '@tycoon/db'],
  // The local file database ships WebAssembly; keep it out of the bundler.
  serverExternalPackages: ['@electric-sql/pglite'],
};

export default nextConfig;
