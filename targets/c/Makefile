CC ?= gcc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra -Werror

all: test_signalfsm

test_signalfsm: signalfsm.c test_signalfsm.c signalfsm.h
	$(CC) $(CFLAGS) -o $@ signalfsm.c test_signalfsm.c

test: test_signalfsm
	./test_signalfsm

clean:
	rm -f test_signalfsm

