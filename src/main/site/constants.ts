export const SITE_ORIGIN = 'https://cg.hnu.edu.cn';
export const LOGIN_URL = `${SITE_ORIGIN}/indexcs/simple.jsp?loginErr=0`;
export const COURSE_LIST_URL = `${SITE_ORIGIN}/courselist.jsp?courseID=0`;
export const ASSIGNMENT_INDEX_URL = `${SITE_ORIGIN}/assignment/index.jsp`;
export const ACTIVE_ASSIGNS_URL = `${SITE_ORIGIN}/assignment/mainActiveAssigns.jsp`;
export const SITE_PARTITION = 'persist:cg';

/** URL that switches the platform's current course context. */
export function coursePageUrl(courseId: string): string {
  return `${SITE_ORIGIN}/courselist.jsp?courseID=${encodeURIComponent(courseId)}`;
}

export function isAllowedSiteUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    return url.hostname === 'cg.hnu.edu.cn' || url.hostname.endsWith('.hnu.edu.cn');
  } catch {
    return false;
  }
}
