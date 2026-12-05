import { defineConfig } from "vite";

export default defineConfig({
  base: "/Projeto-Painel-de-Mestre/",
  server: {
    host: "0.0.0.0",
    cors: {
      origin: "https://www.owlbear.rodeo",
    },
  },
});
