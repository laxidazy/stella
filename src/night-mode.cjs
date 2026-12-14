function nightModePlan() {
  return {
    message: 'Night mode',
    steps: [
      { tv: 'top', action: 'volumeSet', count: 1, query: '0' },
      { tv: 'bottom', action: 'volumeSet', count: 1, query: '10' },
      { tv: 'top', action: 'savedRandom', count: 1, query: '' },
      { tv: 'bottom', action: 'recommendedPlay', count: 1, query: 'random' },
    ],
  };
}
module.exports = { nightModePlan };
