Modifier	Pure?	Updates context?	Emits outputs?	Best For
guard(fn)	Yes	No	No	Blocking/allowing a transition (boolean)
reduce(fn)	Yes	Yes	No	Pure extended-state updates
output(fn | val)	Yes	No	Yes	Emitting declarative commands in a reduce -> output pipeline
transduce(fn)	Yes	Yes	Yes	Computing context + outputs together (Kingly style)
action(fn)	No	No	No	Quick imperative side effects (mutating external signals, logging)