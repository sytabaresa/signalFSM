CC ?= gcc
CFLAGS ?= -std=c99 -O2 -Wall -Wextra -Werror -I../../targets/c

all: test_signalfsm

test_signalfsm: ../../targets/c/signalfsm.c ../../targets/c/signalfsm.h test_signalfsm.c
	$(CC) $(CFLAGS) -o $@ ../../targets/c/signalfsm.c test_signalfsm.c

test: test_signalfsm
	./test_signalfsm

clean:
	rm -f test_signalfsm

