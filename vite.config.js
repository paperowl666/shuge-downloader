import { defineConfig } from 'vite';

export default defineConfig({
    root: 'src',
    server: {
        port: 5173,
        proxy: {
            '/api': 'http://localhost:3000',
            '/downloads': 'http://localhost:3000'
        }
    },
    build: {
        outDir: '../dist'
    }
});
