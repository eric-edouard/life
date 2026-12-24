#!/usr/bin/perl
# Claude Code's PreToolUse hook on Bash (.claude/settings.json): on the owner's Mac, refuses a command that starts a
# build or a test outside tools/heavy.sh's queue. Perl, so a call costs milliseconds.
# His Mac is the one with the release job's state (tools/release-main.sh); any other machine is left alone.
# It reads the command's words as a shell would, so text that only mentions one (grep, echo, a commit message, a
# heredoc) passes. It guards against forgetting, not against evasion: on any doubt or error of its own it lets go.
use strict;
use warnings;

my $release = $ENV{LIFE_RELEASE_STATE} || ($ENV{HOME} // "") . "/.local/state/life-release";
exit 0 if $ENV{HEAVY_HELD} || !-d $release;
local $SIG{ALRM} = sub { exit 0 };
alarm 2;
my $input = do { local $/; <STDIN> } // "";
exit 0 unless $input =~ m{(?:\b|\\[nrt])(?:bunx?|npx|tsc|tsgo|gradlew|xcodebuild|swift)\b}; # raw JSON: a newline is `\n`
exit 0 unless $input =~ /"command"\s*:\s*"((?:[^"\\]++|\\.)*+)"/s;
my %escape = (n => "\n", t => "\t", r => "\r", b => "\b", f => "\f");
(my $command = $1) =~ s/\\(?:u([0-9a-fA-F]{4})|(.))/defined $1 ? chr hex $1 : $escape{$2} \/\/ $2/ge;

my $found;
eval { scan($command); 1 } or exit 0;
exit 0 unless $found;
(my $heavy = $0) =~ s/heavy-guard\.pl$/heavy.sh/;
(my $mini = $heavy) =~ s/heavy\.sh$/mini.sh/;
my $say = "`$found` skips the queue of this shared Mac. Run it on the build Mac (`$mini run <command>`, 2 jobs and "
  . "a queue) or hosted (`gh workflow run portable.yml --ref <branch> -f group=<static|voice|application|linux|apple>`). "
  . "Here only single test files, private or live checks, or what the owner asked for: `$heavy <command>`.";
print qq({"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"$say"}}\n);
exit 0;

# Judges every simple command in a piece of shell.
sub scan {
  my ($text) = @_;
  my @heredocs;
  commands(\$text, \@heredocs, 0);
}

# Reads commands up to the end, or up to the `)` that closes a subshell or $(...).
sub commands {
  my ($s, $heredocs, $is_nested) = @_;
  my (@words, $word, $is_target);
  my $end_word = sub {
    push @words, $word if defined $word && !$is_target;
    $is_target = 0 if defined $word;
    $word = undef;
  };
  my $end_command = sub { $end_word->(); judge(@words); @words = (); $is_target = 0 };
  while ((pos($$s) // 0) < length $$s) {
    if ($$s =~ /\G\\\n/gc) { }
    elsif ($$s =~ /\G[ \t\r]+/gc) { $end_word->() }
    elsif (!defined $word && $$s =~ /\G#[^\n]*/gc) { }
    elsif ($$s =~ /\G\n/gc) {
      $end_command->();
      # A heredoc's body is text. One that never ends takes the rest.
      for my $mark (splice @$heredocs) {
        $$s =~ /\G(?:.*\n)*?\t*\Q$mark\E[ \t]*(?=\n|\z)/gc or pos($$s) = length $$s;
      }
    }
    elsif ($$s =~ /\G[<>]\(/gc) { commands($s, $heredocs, 1); $word .= "" }
    elsif ($$s =~ /\G<<</gc) { $end_word->(); $is_target = 1 }
    elsif ($$s =~ /\G<<-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([\w.-]+))/gc) {
      $end_word->();
      push @$heredocs, $1 // $2 // $3;
    }
    elsif ($$s =~ /\G(?:&>>?|(?:[<>]&|>>|>\||<>|[<>]))/gc) {
      $word = undef if defined $word && $word =~ /^\d+$/;
      $end_word->();
      $is_target = 1;
    }
    elsif ($$s =~ /\G[;&|]/gc) { $end_command->() }
    elsif ($$s =~ /\G\)/gc) { $end_command->(); return if $is_nested }
    elsif ($$s =~ /\G\(/gc) {
      # `list=(a b)` holds words, not a command.
      if (defined $word && $word =~ /=$/) { $$s =~ /\G[^)]*\)/gc }
      else { $end_command->(); commands($s, $heredocs, 1) }
    }
    elsif ($$s =~ /\G'([^']*)'/gc) { $word .= $1 }
    elsif ($$s =~ /\G"/gc) {
      $word .= "";
      until ($$s =~ /\G"/gc || pos($$s) >= length $$s) {
        if ($$s =~ /\G([^"\\\$`]+)/gc) { $word .= $1 }
        elsif ($$s =~ /\G\\(.)/gcs) { $word .= $1 }
        else { $word .= expansion($s, $heredocs) }
      }
    }
    elsif ($$s =~ /\G\\(.)/gcs) { $word .= $1 }
    elsif ($$s =~ /\G(?=[\$`])/gc) { $word .= expansion($s, $heredocs) }
    elsif ($$s =~ /\G([^\s'"\\`\$;&|()<>]+)/gc || $$s =~ /\G(.)/gcs) { $word .= $1 }
  }
  $end_command->();
}

# Reads one `$...` or backtick; the commands inside run, so they are judged too.
sub expansion {
  my ($s, $heredocs) = @_;
  return "" if $$s =~ /\G\$\(\([^()]*(?:\([^()]*\)[^()]*)*\)\)/gc;
  if ($$s =~ /\G\$\(/gc) { commands($s, $heredocs, 1); return "" }
  if ($$s =~ /\G`((?:[^`\\]|\\.)*)`/gcs) { scan($1); return "" }
  return $1 if $$s =~ /\G(\$\{[^}]*\})/gc;
  $$s =~ /\G(.)/gcs;
  return $1;
}

sub judge {
  my @w = @_;
  my $name = "";
  # Peel off what runs another command, down to the program that starts.
  while (@w) {
    if ($w[0] =~ /^(?:if|then|elif|else|do|while|until|!|\{|\w+\+?=.*)$/s) { shift @w; next }
    ($name = $w[0]) =~ s{.*/}{}s;
    if ($name =~ /^(?:ba|z|da)?sh$/) {
      shift @w;
      shift @w while @w && $w[0] =~ /^[-+]/ && $w[0] !~ /^-\w*c$/ && ($w[0] !~ /^[-+]\w*o$/ || shift @w);
      return @w > 1 && $w[0] =~ /^-\w*c$/ ? scan($w[1]) : ();
    }
    return scan(join " ", @w[1 .. $#w]) if $name eq "eval";
    last if $name !~ /^(?:env|command|exec|nohup|nice|time|g?timeout|caffeinate|xargs|xcrun|arch|sudo)$/;
    return if $name eq "command" && @w > 1 && $w[1] =~ /^-[vV]/;
    shift @w;
    shift @w while @w && ($w[0] =~ /^-[usIC]$/ && $name =~ /^(?:env|g?timeout|xargs)$/ ? shift @w : $w[0] =~ /^(?:-|\d+(?:\.\d+)?[smhd]?$|\w+=)/);
  }
  return unless @w;
  my ($program, @args) = ($name, @w[1 .. $#w]);
  return if grep { /^--?(?:help|version)$/ } @args;
  if ($program =~ /^(?:bun|bunx|npx)$/) {
    my $is_run = $program ne "bun";
    while (@args) {
      if ($args[0] =~ /^(?:--cwd|--filter|-p|--package|--config|--env-file|--preload|-r)$/) { splice @args, 0, 2 }
      elsif ($args[0] =~ /^-/) { shift @args }
      elsif (!$is_run && $args[0] =~ /^(?:run|x)$/) { $is_run = $args[0]; shift @args }
      else { last }
    }
    my $script = $args[0] // "";
    $found = "bun test" if !$is_run && $script eq "test";
    $found = "bun run check" if $is_run eq "run" && $script eq "check";
    $found = $script if $script =~ /^(?:tsc|tsgo)$/;
  }
  elsif ($program =~ /^(?:tsc|tsgo)$/) { $found = $program unless grep { $_ eq "-v" } @args }
  elsif ($program eq "gradlew") { $found = $program unless grep { $_ eq "--stop" || $_ eq "--status" } @args }
  elsif ($program eq "xcodebuild") {
    # With no action xcodebuild builds; the options below only read or export.
    return if grep { /^-(?:list|version|show(?:sdks|BuildSettings|destinations|TestPlans)|export|download|resolve|license|create|import|check|runFirst|usage)/ } @args;
    return if grep({ $_ eq "clean" } @args) && !grep { /^(?:build.*|test.*|archive|analyze|docbuild|install)$/ } @args;
    $found = $program;
  }
  elsif ($program eq "swift" && ($args[0] // "") =~ /^(build|test)$/) {
    $found = "swift $1" unless grep { $_ eq "--show-bin-path" } @args;
  }
}
