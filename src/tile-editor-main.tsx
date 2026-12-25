import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { TileEditorWindow } from './editor/TileEditorWindow';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TileEditorWindow />
  </StrictMode>,
);
