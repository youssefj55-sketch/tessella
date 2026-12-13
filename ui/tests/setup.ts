// jsdom has no layout: give it the few layout calls the interface makes.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {};
