import { io } from 'socket.io-client';

const SOCKET_URL = process.env.REACT_APP_SERVER_URL || '';

export const socket = io(SOCKET_URL, {
  path: '/socket.io',
  transports: ['websocket'],
  autoConnect: false,
  withCredentials: true,
});





