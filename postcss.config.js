import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import viewportFallback from './postcss-viewport-fallback.js';

export default {
  plugins: [tailwindcss(), autoprefixer(), viewportFallback()],
};
