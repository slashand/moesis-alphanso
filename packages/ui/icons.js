// The drawings that the pages of Moesis share, so one thing carries one sign everywhere. Each is the path of a 16 by 16
// picture, drawn as a line in the colour of its text.
window.moesisIcons = (() => {
  'use strict';
  const paths = {
    lock: 'M4 7.2h8v6H4zM5.6 7.2V5.4a2.4 2.4 0 0 1 4.8 0v1.8M8 9.6v1.4',
    plus: 'M8 3.5v9M3.5 8h9',
    bookmark: 'M4 2.5h8v11l-4-3.3-4 3.3z',
    slash: 'M10.5 2.8 5.5 13.2',
    raise: 'M3 2.5h10M8 13.5V5.8M4.6 9.200 8 5.800l3.400 3.400',
    chevron: 'M4 6l4 4 4-4',
    colors: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 2v12M8 5h4.8M8 8h6M8 11h4.8',
    check: 'M3.5 8.5l3 3 6-7',
    refresh: 'M13 8a5 5 0 1 1-1.6-3.7M13 3v2.6h-2.6',
    folder: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z',
    send: 'M8 12.5v-9M4 7.2l4-3.9 4 3.9',
    user: 'M8 8.2a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4zM2.8 13.4c.6-2.3 2.7-3.6 5.2-3.6s4.6 1.3 5.2 3.6',
    storage: 'M3 4.5C3 3.4 5.2 2.5 8 2.5s5 .9 5 2-2.2 2-5 2-5-.9-5-2zM3 4.5v7c0 1.1 2.2 2 5 2s5-.9 5-2v-7M3 8c0 1.1 2.2 2 5 2s5-.9 5-2',
    records: 'M3 2.5h7l3 3v8H3zM10 2.5v3h3M5.5 8.5h5M5.5 11h3',
    chart: 'M2.5 13.5h11M4.5 11V7.5M8 11V3.5M11.5 11V6',
    map: 'M2.5 4.5 6 3l4 1.5L13.5 3v8.5L10 13l-4-1.5L2.5 13zM6 3v8.5M10 4.5V13',
    info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.2v3.6M8 5.1v.2',
    close: 'M4 4l8 8M12 4l-8 8',
    mic: 'M8 10.2a2.2 2.2 0 0 0 2.2-2.2V4.3a2.2 2.2 0 0 0-4.4 0V8A2.2 2.2 0 0 0 8 10.2zM4.2 7.6a3.8 3.8 0 0 0 7.6 0M8 11.4v2.3',
    signOut: 'M6.5 13.5h-3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h3M10.5 11l3-3-3-3M13.5 8H6',
    eye: 'M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8zM8 9.8a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6',
    live: 'M1.5 8.5h3l2-5 3 9 2-4h3',
    people: 'M6 7.6a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM1.8 13c.4-2.2 2.1-3.4 4.2-3.4s3.8 1.2 4.2 3.4M10.7 3.3a2.1 2.1 0 0 1 0 4M12 9.9c1.3.5 2.1 1.6 2.3 3.1',
    context: 'M8 2.2v2M8 11.8v2M2.2 8h2M11.8 8h2M8 10.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z',
    branch: 'M4.5 4.8v6.4M4.5 4.8a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8zM4.5 14a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8zM11.5 6.8a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8zM11.5 6.8c0 2.6-7 1.6-7 4.4',
    skill: 'M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9L2.4 6.3l3.9-.5z'
  };
  return { paths, svg: (name, size = 16) => `<svg class="sign-icon" viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true"><path d="${paths[name]}"/></svg>` };
})();
