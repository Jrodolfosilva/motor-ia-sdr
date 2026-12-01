// Usuário logado no painel, disponível para qualquer tela (o que mostrar para admin x editor).
import { createContext, useContext } from 'react';
import type { AuthUser } from './api';

export const UserContext = createContext<AuthUser | null>(null);
export const useUser = () => useContext(UserContext);
/** Admin vê custos, modelos de IA, usuários e cria/exclui agentes. Editor não. */
export const useIsAdmin = () => useContext(UserContext)?.role === 'admin';
