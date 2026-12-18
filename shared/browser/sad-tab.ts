/** Plain-language text for the sad-tab page. */
export function sadTabMessage(reason: string): string {
  switch (reason) {
    case 'oom':
      return 'This page ran out of memory and was stopped. Close some tabs and try again';
    case 'killed':
      return 'This page was stopped by the system or another program';
    case 'launch-failed':
      return 'The page could not be started';
    default:
      return 'This page crashed';
  }
}
