import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    build: {
        rollupOptions: {
            output: {
                manualChunks: {
                    'vendor-react': ['react', 'react-dom', 'react-router-dom'],
                    'vendor-three': ['three'],
                    'vendor-charts': ['recharts'],
                    'vendor-pdf': ['jspdf', 'html2canvas'],
                    'vendor-ui': ['framer-motion', 'gsap', 'lucide-react', '@radix-ui/react-dialog', '@radix-ui/react-select'],
                    'vendor-supabase': ['@supabase/supabase-js'],
                },
            },
        },
    },
    server: {
        port: 5100,
        strictPort: true,
    },
});
