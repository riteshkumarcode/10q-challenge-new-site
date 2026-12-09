import { fileURLToPath } from "node:url";

const config = {
  plugins: {
    // Scan for class names from this app directory, not process.cwd(), so CSS generation does not
    // depend on where the server process was started (e.g. server.js run from another directory).
    "@tailwindcss/postcss": { base: fileURLToPath(new URL(".", import.meta.url)) },
  },
};

export default config;
