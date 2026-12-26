import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TileEditorWindow } from './editor/TileEditorWindow';
import { bootstrapTheme } from './theme/store';
import './styles.css';

bootstrapTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TileEditorWindow />
  </StrictMode>,
);
