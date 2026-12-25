import { defineConfig } from 'vite';
import { lookup } from './src/i18n.ts';
import record from './src/record.json' with { type: 'json' };

export default defineConfig({
  base: './', // relative links, so the built folder works on any static host and under any path
  build: { rollupOptions: { input: ['index.html', 'owner.html'] } },
  plugins: [
    {
      // The English words are in the HTML too: the page still says what it is when the program does not load.
      name: 'words-in-html',
      transformIndexHtml: (html) =>
        html
          .replace(/<[^>]*data-t="([^"]+)"[^>]*>(?=<\/)/g, (tag, path: string) => tag + lookup(path))
          .replace('%contract%', `${record.explorer}/address/${record.agentBudget}`),
    },
  ],
});
