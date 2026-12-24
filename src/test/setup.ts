import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// Com a suíte inteira rodando, uma troca de tela passa de 1 s, que é a espera padrão.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => cleanup());
