declare module './lib/image-compare-viewer.min.js' {
  export default class ImageCompare {
    constructor(element: Element | null, options?: Record<string, any>);
    mount(): void;
  }
}

