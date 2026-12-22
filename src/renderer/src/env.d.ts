/// <reference types="vite/client" />
import type { CourseAppApi } from '../../shared/api';

declare global {
  interface Window {
    courseApp: CourseAppApi;
  }
}

export {};
