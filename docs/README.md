<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="logo/logo-dark.svg">
    <img src="logo/logo.svg" alt="office hours" width="380">
  </picture>
</h1>

One page with two sides. The **public page** answers what colleagues would otherwise
interrupt you for: may I interrupt now, when are you available, has this been answered before,
who is waiting on whom. The **desk** is yours alone: what to do next, one question at a
time, and one box to type everything into. Working at the desk is what keeps the public
page true, so there is nothing to maintain.

PowerShell serves it, plain JavaScript draws it. No installation, no packages, and no
internet access, unless you follow a calendar by its address. About 700 lines of PowerShell and 5900 of JavaScript, so it can be reviewed.

It needs Windows 10 or 11, with the PowerShell 5.1 that is part of it, and a browser from mid-2024 or later.

## Start

1. Get the files: on GitHub open **Releases** and download `office-hours-….zip` of the newest version, which has
   only what you need to run it, or clone the repository.
2. If you downloaded the zip, right-click it, choose Properties, tick **Unblock**, then
   extract. Otherwise Windows refuses to run the script, and the window says so.
3. Double-click `start.bat` in the main folder.
4. Your desk opens at http://localhost:8080. Open the public page (the eye at the top) and
   press **Edit** beside a section to replace the examples, or **Remove them** on the desk.
   Under **About me** put your name. Your time zone is there already, as your browser says it: have a
   look at it once, because a browser that hides such things can name a wrong one.

Settings (port, sharing, data folder) are at the top of `start.bat`.

## Who can do what

- **You**: whoever opens `http://localhost:8080` on the computer it runs on. Only there can
  anything be set, changed or answered, and only there is the desk sent.
- **Everyone else** can read the public page, send questions and ask for a short talk.

**See it exactly as a colleague**, on the public page, opens `/?as=guest`: the server then
treats you as a colleague, so what you see there is what they get.

There is no login. Names on questions are typed in, not verified, and traffic is plain
HTTP. Keep client data, credentials and system details off the page. Do not run it on a
machine where other people log in: they would count as the owner. Do not put a proxy or a
tunnel in front of the site: its visitors would reach the site from this computer, and
could count as you.

## The desk

**The box** in the header, on the desk, the schedule and Plan, takes plain text as a task.
Without a day it has no date and waits under **No date**, at the end, after Today, This week and
Later: promises first, then the newest. The box is one line until you use it. Then it unfolds
over the page and says who will see the result, in the exact words of the sign. A few first
words do more:

| You type | What happens | Who sees it |
|---|---|---|
| `call Maria tomorrow` | A task that starts tomorrow. The day goes at the end: `today`, `friday`, `next week`, `5 jan` | You |
| `write the report ~6h from monday by 15 jan` | A task with a planned effort (`~6h`, `~90 min`, `~2 days`), a start and a deadline (`by` or `due`). Each can be left out. They go at the end of the line: "set the timeout to ~5 min" stays as it is | You |
| `sketch the cover #drafting` | A task in a category. In a sentence, as in "announce it in #general", the word stays where it is | You |
| `focus 50 on event contract` | Your sign says Focusing, and the task starts | Everyone sees the sign, not the topic |
| `busy until 15:00 steering group` | Also `away 45`, `available until 16:00`, `lunch`; `back` returns to your hours | Everyone |
| `home`, `office tomorrow` | Where you work, today or on the day you name | Everyone |
| `desk 4.127 friday` | At which desk you sit, or have booked | Everyone |
| `hours from 9:15` | Other hours on one day; the finish follows from your usual duration, unless you had already made that day shorter or longer. Also `hours 10-18 tomorrow`, `hours until 16:00`, `hours usual` | Everyone |
| `leave 3 aug to 14 aug` | Planned leave, with the working days it takes. Also `leave friday`, `leave next week` | Everyone, as "On leave" |
| `owe Nikos review of the design friday` | A line under "Waiting on me", with the day | Everyone; Ctrl+Enter keeps it to yourself |
| `chase Maria sign-off tomorrow` | A task to chase someone | You |
| `weekly 3 Kafka course goal 60` | An entry in the long game; also `daily: ...` and `workdays: ...` | You |

What it does not understand becomes a private task, and so does a sentence that only
happens to start with one of these words, such as "free up some space". A command also
works when typed with the Greek keyboard layout on.

**Dates** are written in the order that Windows has in its short date, under Region: "23 Sept" and
"23 Sept 2026", or "Sep 23" and "Sep 23, 2026". If the year comes first there, the order of your
browser counts, and that is also what colleagues see. A change shows on the open page within half a
minute. To have another order than Windows, add `set "SITE_DATES=d/M/yyyy"`, or `M/d/yyyy`, to the
settings in `start.bat`.
In Firefox the fields for a date go by the language of Firefox instead.

What you type is read in the same order, so `1/4` is 1 April or January 4. With a month in letters
both orders are understood, also with a weekday or a year, as in `by 15 jan` and `by Fri, Jan 15, 2027`.
Only `jan 15` by itself needs by, on, for or due before it if you have the day first: "Budget jan
27" may mean a year.

- **Today** holds the promises that are due, then the tasks of today and those left over.
  Everything moves up by itself: a task for Thursday waits under "This week" until Thursday.
  A white row marked Public is a line of your public page; ticking it takes it off there.
- **Start** on a row sets your sign to Focusing for 50 minutes, or until your next busy time.
  While it runs, one line says where you are with it, so it is easy to pick up again. When
  the time is over the sign goes back by itself. Colleagues see the title only if you start
  something under "Working on", which they can read on your page anyway.
- **Stop**, or the end of the time, asks whether it is **Completed** or **More work needed**. With
  the second it stays on your list, with the time measured so far, and you can say how much is
  still needed.
- **Start, deadline, planned and measured effort** are in **Edit** on a row (or F2, or a double
  click). All of them can stay empty.
  - **Planned effort** is your estimate. It changes only if you change it, so you can compare.
  - **Measured effort** is the time you focused on the task, counted by itself. **+30 min** adds
    time you worked without pressing Start, and in the form you can correct the total.
  - "Still needed" is kept beside both, also if you change the plan later. The row then says how
    much more or less than planned the task will take. In **Edit** you can change it, or empty it
    to go by the plan again. When you complete the task, both figures are shown once more, and
    under "Done today".
  - **Start** is a day of your own choice: the task waits until then and never comes up earlier.
    Without one, a task with a deadline comes up by itself, early enough for two hours of work a
    day and one day in hand. The calendar of the **Deadline** begins with the start.
  - **What there is to do today** is the work left, spread over the days until the deadline by the
    working time each of them has. Leave, holidays, entries in your own calendars and agreed talks
    are left out. A calendar whose entries are no work, such as "Commute", can be unticked in
    **Schedule** under **Calendars**: **Takes time from tasks**. A measured effort that you type in counts as done earlier, +30 min as today.
  - **Overbooked** is a warning if all tasks due by a day together need more than the working time
    until then, or from their start on. The sentence above the list names the tasks, the period
    and the hours; each task concerned says it in short. You see it already while you choose dates.
  It counts working hours only, and it cannot know about work that is not on the list.
- **A category** groups tasks of one kind. Type `#drafting` at the end of the line, or fill in
  **Category** in **Edit**. Each task has one at most, and nothing has to be set up: a category is
  there as long as a task has it, and it gets a colour of its own. After `#` the box offers the
  ones you have, and Tab takes the first. `#client_work` is written "Client work". Once there is
  a category "Drafting", a task typed as "Drafting: Back page" goes into it as well.
- **By urgency / By category**, above the list, appears with your first category. By category you
  see all open tasks, also those for later, and what is planned and measured in each group. The
  group with the most urgent task is first. This browser remembers the choice and folded groups.
- **Assignments** are hours you get for a month, to be used up by its end; what is left then is
  gone. They have no deadline and are never "done". A task that is delivered on a day stays a task.
  - On the desk each has one bar: **used**, **planned** and **will lapse**. All bars are equally
    long, and the black line is the even share so far. A bar that ends well before it is being
    neglected. The heading folds the whole part to one line. Until a month with hours begins, one
    line says what is coming, and the plan for it is in **Plan** already.
  - **This week** is what this week should hold, set as of its Monday, so that it does not move while
    you work. All assignments get to the same share of their hours, so one that fell behind gets
    more in the weeks that are left.
  - **Start** counts the time by itself. So does work on a task of the same category:
    `box plan ~6h by 22 jan #packaging` draws from Packaging. Focus on another task, a promise
    or a public work item counts for "Everything else". Focus without a topic is not counted.
  - **Assignments** in **Plan** has the plan week by week, and there you fill in what Start did not
    see: type the hours of the whole week, Enter goes down. A week that is all leave stands there with
    0 h and cannot be filled in; work that is counted in it is shown. Beside this week stands what is
    still planned for it. "Not assigned yet" is working time that is over and has no entry. Or type
    `did 3h packaging yesterday` in the box.
  - **The weeks to come** are planned in the same table. The faint figures are the page's own: all
    assignments get to the same share of their hours. Type a figure and that week gets exactly so much;
    the page plans the rest around it, in the other weeks and for the other assignments. `0` is nothing
    in that week, and an empty field is planned by the page again. "Everything else" keeps time free in
    the same way. What you schedule still counts at least. Once the week begins, its fields hold what you
    did, and your plan is the goal of that week. An assignment that you remove takes its plans along.
  - Once a month is over, its hours are closed: **By week** and **Names and hours** only show them.
    The box still takes time for the last six days, such as `did 3h packaging friday`, also if they
    were in the month before.
  - **Total** adds up each week, what was entered or what is planned. If it is more than your usual
    week has, the total is in the colour of warnings and "More than the week has" says by how much. An
    assignment that has used or planned more than its hours says so in the last column; one without
    hours says nothing there.
  - The plan always goes by your usual week, without holidays, leave and days on which you do not
    work. Other hours on a single day do not change it. A week holds its usual hours and no more: one
    that you fill in ahead has nothing left, and much time entered at its beginning makes the rest of it
    shorter. If you change the usual week, the weeks that are over keep theirs.
  - What you schedule for an assignment in the **Schedule** goes first: its week gets at least that much,
    also all the hours of the month and more than the week has. The other weeks of that assignment give
    it back, and the other assignments move to where there is room. Point at a figure, and it says how
    much of it is scheduled.
  - **Overtime**, the last line, is only for information and changes no other figure. It is what you
    worked beyond your usual week: the hours of the days that are over, as you entered or corrected
    them, less what the usual week has for them. A shorter day makes up for a longer one in the same
    week. Work at the weekend or on a holiday from a calendar is overtime; a day that you entered as
    leave or as a day off has no hours at all. A month without any hours shows its overtime as well, for
    the weeks with days that the page noted or that you corrected.
  - Meetings are work, so calendars take nothing off, except whole days away. Other tasks with a deadline and an effort take their time
    first, and so does what a delivery needs beyond the hours of its assignment. A day off that is over can still be entered: `leave yesterday`, or in Plan.
  - **Tasks** breaks them down: open an assignment and type its tasks one after another, such as
    `write the test plan ~4h by 20 jan`, each with Enter. They are the same tasks as on the desk;
    one without a day waits there under "No date". Each assignment then shows what is used, what its
    open tasks still need, and what is not broken down yet, or how much more than its hours the
    tasks need. A task counts for the month of its deadline, or else of its start. Without either
    it counts for the month in which you typed it there, and once that is over, for now.
    A line that could not be saved waits below the field to be tried again.
  - What you typed in **Edit** and did not save is there again when you edit that task the next time,
    as long as the page is open. **Cancel** forgets it.
  - **Names and hours** changes them for the month that is shown and those after it, until you change
    them again. `allocate 30h packaging from february` does the same. An assignment that you remove
    ends: it keeps the hours that were worked, and with the same name it comes back.
  - In the first days of a month the desk says if the last days of the one before still lack hours.
- Tasks that run from the first to the last day of a month with an effort are probably such hours.
  The page asks whether to make them assignments. Those that are there already get the new hours.
- **Remove this task** is in **Edit** too, so nothing beside Start can delete anything. (The Delete
  key on a row does it as well, with Undo.)
- **Question** shows one question at a time, blocking ones first. Answer it, promise an
  answer for a day (they see that day, and it comes back to you then), or put it off. While
  you focus or are busy the others wait behind one line, and only a blocking one opens. The
  one you are answering stays in front until you are done with it.
- **To chase** lists what others owe you and is late, from your public page.
- **The long game** is work that adds up over months. The marks are the last eight weeks,
  or 14 days for daily work.

Every change can be taken back for 8 seconds, with **Undo** in the notice at the bottom right, or
Ctrl+Z. Its cross puts the notice away and undoes nothing. Two open tabs do not
overwrite each other, and Undo takes back only its own change: what you saved in another tab
since stays, also in the same day, task or list.

**Keys**: `/` the box, `F` focus, `Q` answer the question, `P` desk or public page, `D` plan, `S`
desk or schedule, `?` all of them. In a list: Up and Down, Space ticks, Enter starts, F2 edits, Delete removes.

**Alert me when a question arrives** gives desktop alerts while the page is open in a tab.
During focus or busy time only a blocking question raises one; the others come as one alert
afterwards. The tab's title counts the questions, and `!` means that one blocks someone.

## The public page

- **The sign** is one word, a colour and a shape. The lighter the colour, the more available
  you are. It says where it comes from: set by you, your usual hours, or your calendar. If
  the page loses touch with your computer, the sign turns into an outline and says so. The
  icon in the browser tab has the same colour and shape, so a pinned tab is enough.
  Below it stands where to find you: "In the office today, desk 4.127". After work it tells
  about your next working day.
- **Asking** comes first. While someone types, earlier questions and answers on the same
  subject appear. Other visitors never see who asked. A question can also be for you alone:
  then only you and the browser it was sent from get it.
- **Your question** shows whoever asked the answer, in the browser they asked from. An open
  question can be taken back.
- **Need 15 minutes?** offers available times, on the half hour, from your hours and calendar. A
  request comes to your desk. **Agree** makes that time busy for everyone and offers a calendar file
  to open in Outlook, for you and for them; nothing is sent by itself. If you set a booking
  link under "About me", that is shown instead.
- **Work items** nobody has touched for 14 days fold away as "older", and the desk asks you
  whether they are still current. Sections with nothing in them are not shown.

The urgency of a question is whatever the person chose: nothing checks it. Nothing limits
how many questions one person sends either.

The page can only be reached while this computer is on and awake. Put the link and your
usual hours in your Teams status message, so colleagues find both.

## Themes, light and dark

The foot of the desk and of the public page stands at the bottom of the window while the page
scrolls; only in a very low window it scrolls along. There everyone chooses how the page looks
to them:

| Theme | What it is like |
|---|---|
| **Soft** | Round corners, light lines, a little blue. This is the one everyone starts with |
| **Graphite** | Quiet greys, fine lines, small headings |
| **Paper** | A printed page, with a serif typeface |
| **Clay** | Warm earth colours, round corners, classic headings |
| **Aegean** | White walls and a blue sea |
| **Dusk** | An evening sky in violet, everything round |
| **Blueprint** | A technical drawing, on a grid |
| **Console** | A terminal: one typeface for everything, on striped paper |
| **Poster** | Bold headings, thick lines, hard shadows |
| **Clear** | The strongest contrast (at least 7:1 for all text) |

In a narrow window two letters, **Aa**, stand for each theme, and its name shows under the pointer.
The half circle, the sun and the moon beside them go with each theme: **automatic**, **light** and
**dark**. Automatic follows the computer of whoever is looking.
A choice is kept in that browser only: yours counts for both sides of your site and changes
nothing for colleagues. What the colours mean is the same in every theme: available is green, focus
amber, busy dark red, away grey, each with its word and its shape.

On paper the page is always light. If Windows uses a contrast theme, it sets the colours itself,
and a theme changes only the typeface and the lines. The colours need a browser from mid-2024 or
later, and the typefaces are those of Windows: elsewhere a similar one is used.

To change a theme or to add one, see the top of `site/src/style.css`: a theme is one block of values.
A new one also needs its name in `LOOKS` in `site/src/app.js`, and `site/tests` then checks its contrast.

## Your hours, where you work, and your desk

**Plan** is a page of its own, at the top of every page or with the key `D`; the button beside
**Next days** on the public page leads there too. Save and Cancel bring you back to where you were.
It has two parts: **Days**, with a switch between **Next two weeks** and **Usual week**, and below
it **Assignments** (described above), with the tabs **By week**, **Tasks** and **Names and hours**. Each part
has its own Save and Cancel, and neither loses what is typed in the other.

- **Usual week** is the default that every day follows: how long you work, your hours, place,
  commute, lunch break and regular busy times for each weekday. **Duration** is how long you work
  that day, such as 7.5 or 7:30: change it and the finish moves, or type only a start as the
  hours. **Every working day like Monday** gives all of them Monday's start and lunch break, and
  each day keeps its duration. The two arrows in the field make it a quarter of an hour longer or
  shorter: click, hold them down, or press the up and down arrow keys. The effort of a task
  has them too, and so has a commute in its card in the Schedule, where one step is five minutes.
  A day that is too short for the lunch break gets none. A day without hours is one line, **Not
  working**: choose a place there and its fields open, or choose Not working to empty a day.
  - **First day of work**, below the days, is where your plan begins. The first week and its hours
    count from that day on, **By week** and the other tabs go back no further than its month, and
    the page for correcting past days begins with it. If work was entered before that, the page asks
    before it saves. Only you see it. Without a date the months go back without end.
  - **Lunch break**: `13:00` is half an hour, `13:00-14:00` a whole one. Colleagues see "Away,
    back at 13:30" with "Lunch break." and cannot ask for a talk then. It counts as part of your
    hours, and needs some before and after it: a day that ends with lunch has no break. A break
    that does not count is a gap in them, as in `09:00-13:00, 13:30-17:00`. Typed into the box,
    `lunch` lasts as long as the usual break of that day, or an hour if there is none.
  - **Busy** is for what comes back every week, such as `10:00-10:30 stand-up`. Colleagues see
    the time as busy, with the text you add, and cannot ask for it. What is in a calendar that
    already shows them your busy times need not be entered here.
- **Next two weeks** is for the days that differ: one line for each of the next 14 days, with
  other hours, the place, your commute and the desk you booked. Here too a start alone is enough.
  What you choose for a day stays, also when the usual week changes later; choose **Usual** to
  let it follow again. The desk number belongs to the office: at home its field is closed.
- **Commute** stands beside the hours, in both views: the minutes to the office and back. It is
  `60 + 60` unless you say something else; `45` means each way, `45 + 30` there and back, and `0`
  none. A weekday keeps what you enter under Usual week, a single day what you enter under Next two
  weeks. Every day at the office has both ways in the Schedule: the first ends when your hours
  begin, the second begins when they end. Only you see any of it, and it is no working time. The
  travel times are yours: the page does not know the traffic. Below the usual week you can say where
  your **Home** and the **Office** are. A click on a commute then opens the route between them in
  Google Maps, for the time of that trip: arriving when your hours begin, or leaving when they
  end, with the traffic that is usual then. With the icons beside the addresses you choose how you
  travel: by car, by public transport, on foot or by bicycle, where Google knows such routes, or
  all of them side by side. Google learns the addresses and the time at that
  moment; nothing is sent before. What your calendars say about commutes is shown as it is,
  beside the planned ones.
- **Leave and other days off** are below the days, with the working days each of them takes.
  Colleagues see the text you give it, "On leave" if you change nothing.
- **Holidays**: press **Follow the Greek public holidays** once. They come from the public
  calendar that Google keeps of them; the page has no list of its own. It is fetched again
  every day while the page is open. When a day is moved there, as May Day often is, your days
  off move with it, and the desk tells you what changed. How soon a decree shows up there is
  up to Google. Clean Monday, Good Friday and Holy Spirit Monday are not days off at every
  employer: untick those on which you work.
- The days of each calendar are folded into one line under **Holidays**, such as "Holidays in
  Greece 14 days, 1 unticked". A click opens the list, and it stays the way you leave it.
  Holidays that are over stay in the Schedule for a month. With a day in **Past ones since**, below that
  list, all of them since then are fetched and stay, also for By week and for correcting past days.
- **Today** is quicker on the desk, in the line above the day: when you really began, **Office /
  Home**, and the desk number. Type the **Start**, such as `9:15` or `915`, and the finish follows
  from the usual duration of the day; emptied, the usual hours are back. The box does all of it as
  well, for any day: see `desk` and `hours` above. There a desk needs a number; one "by the
  window" goes into the field or into Plan.

Colleagues see it at once: today's desk on the sign, the other days under **Next days**, which
goes as far as you have planned, up to two weeks. The available times they can ask for follow the
hours of each day.

- **A day off goes first.** What was planned for that day is not shown, so a desk booked
  before you took leave sends nobody there. It is still in the page's data.
- **A day at home gives the desk up**, so changing back to the office asks for the number again.
- **The lunch break and the busy times of the usual week stay** on a day with other hours, as
  far as they lie inside them.
- **A day that is over** is no longer shown to colleagues. Two days later it is also deleted from
  the public data, with the next change to the public page. While a day lasts, the desk notes its
  hours, place, desk and commute in your private file, or that it is a day off. For a year the
  Schedule shows it as noted. About days before that it says nothing: nothing is made up.

Nothing is booked for you: the number is only shown.

### Correcting days that are over

On your page a day that is over stays as it was, with its commutes; only comments can still be added. If
one was noted wrong, or was before the desk began to note them, double-click `correct-past-days.bat`
while the site is running, or open `http://localhost:8080/?correct`. That page shows two weeks of days
that are over, further back with **Earlier** for about a year or to your first day of work, and nothing else.

- Change the hours, place, commute, desk number or lunch break of any of them and press **Save**.
  Only those days are saved, in your private file. Nothing else on your page changes, and nothing is
  noted or shared while you are there. **Back to my desk** leads to your page as it always is.
- **Nothing noted** is a day the page knows nothing about. Choose a place and the fields open with
  your usual hours, for you to correct. A day you added that way can go back to Nothing noted.
- A **holiday** on which you worked gets a place and hours the same way.
- What you corrected stays, also longer than the year of the other notes: neither a plan nor a calendar
  takes its place later. The Schedule shows it, and the shares of your assignments follow its hours.
- **Leave** is the exception: it is entered in Plan, and goes before what is noted.

## Your calendars and the schedule

**Schedule** at the top, or the key `S`, shows your week with its number (as calendars in Europe
count it, ISO 8601): the entries of all your calendars together, with your hours, commutes, lunch
breaks, leave, holidays, desk, deadlines and agreed talks. Only you see it. What you planned
yourself, such as work, the commute and the lunch break, has a dashed border.

The ground of a day says what kind it is: **working hours** are green (point at them, and it says from
when to when and how long that is), a **holiday** is grey,
**leave** is violet with stripes, and a **day without working hours**, such as your weekend, is
faintly grey. A holiday comes from a calendar you follow or
imported as days off; what you enter yourself under Plan counts as leave. A holiday within
your leave is shown as a holiday.

**Scheduling work**: click into a day, from today on, choose what you want to work on then, and press
**Schedule it**. A click
means an hour, or less if something else follows; pull with the mouse for another length. On a phone, or
with the keyboard, the **+** beside the day does the same. The field finds all three kinds of work:

- your open **tasks**, the most urgent first;
- **assignments** that have hours left for that month: all of its hours, less what is used and what you
  have scheduled already, however By week has spread them. It takes no more than that. An assignment
  without hours has no limit;
- anything else becomes a **new task**, with the same shortcuts as in the box, such as
  `prepare the slides ~2h by 8 jan #packaging`.

Beside the start and the duration stands what is **planned**: the time you allot to the work. It follows
the duration until you enter another figure, and again if you empty the field. If the two differ, the entry says it, an assignment gives only that much of
its hours, and the question afterwards offers it.

One task can be planned as often as you like. Drag planned work to another time or day, pull its lower
end for longer, or click it for its card. Colleagues see nothing of it: during planned work you are
available, unless you start a focus time.

**A plan is no proof**, so nothing counts by itself. Once the time is over the entry asks **Worked on
it?**, and so does the desk under **Scheduled work**, where the work of today stands as well. **Yes** adds
what is planned to the task or the assignment, and so to By week; **Other** takes another figure, **No**
adds nothing. The figure is always the whole of it: what a focus time has measured during that time, what
you have answered for the same work at the same time, and what is in hours that you entered for that week
is part of it and is not added again. When a task is done or removed, what was still planned for it goes
too.

**Hours for the whole week**: if you enter more hours in By week than have passed of that week by then, the
rest can only be for the time to come, and the notice says how much that is. Then what you schedule there, or measure with **Start**, is within
them, as far as they go: it is not added again, neither to By week nor with your answer, and it can be
scheduled also if the month has no hours left. What you scheduled first has them first. It stays so until
you type other hours for that week. This goes for assignments that have hours typed in for that week. Work
outside your working hours, such as in the evening, is added as always if you entered only what had passed.
Once the hours fill the whole week, everything that is scheduled within your working hours of that week is in
them, also if you plan more for it than it lasts. Only what goes beyond the figure of its assignment is added.
Overtime that you have done already is no time to come: before the week is over, add it with
`did 2h packaging` instead of typing it in By week.

**Until midnight** you can still change what is over: drag it, pull its end, or click it. Its card has the
**start**, the **duration** and what is **planned** for it: the time you allot to the work, which is what
counts in By week and need not be as long as the entry. As long as the two are the same, what is planned
follows the duration; enter another figure, higher or lower, and it takes the place of the old one. It
cannot be less than what a focus time, or another entry for the same work that you answered before, has
in that time already. `0` is the same as **No**: then only what was measured counts. As long as the
figure lies within hours that you entered for the whole week, By week stays as it is. If you type fewer
hours than an entry has that you answered before, what you typed stands, also when you move the entry; a
higher figure adds no more than the difference, or all of it if you typed `0` for that week. If two entries
for the same work share time, that time counts once, for as long as one of them has it. When By week changes
by something else than the figure does, such as when they share no time any more, the notice says by how
much. **Remove** takes its time out of By week as well. Moved to a time that is still to come, it is a plan again and asks once more. Once the day
is over it stays as it is; only an open question can still be answered. A click beside the
card saves another time and leaves the question open, but a figure that you typed is an answer there too.
Enter is the same as **Yes**.

**Moving entries**: what has six dots at its end can be moved: drag it. The **lunch break** moves within
its day, in steps of a quarter of an hour, wherever there is work before and after it; colleagues
see the new time, and the usual week stays as it is. A **deadline** moves to another day of the
week shown, from today or the start of the task on. With the keyboard go to the entry with Tab,
move it with the arrow keys, and press Enter, or Escape to leave it. Every move can be undone.
Entries of your calendars and agreed talks stay where they are.

**The card of an entry**: a click or a tap on any entry opens it, also on a phone, where nothing can
be dragged. It takes a **comment**, which stands on the entry and which only you see; for an agreed
talk it is the private note of the question. The lunch break has its start there, and a deadline its
day. A **commute** has its **duration**: the way there ends when your hours begin and the way back
begins when they end, so only the other end moves, in the card or by dragging the short line at that
end. This counts for that day alone; if a day at the office has no commute, click its place, such as
"Office, desk 4.127". What a trip really took can be entered until midnight. Once the day is over its
commute stays as it is and takes only a comment; "Correcting days that are over", above, says how
to change it later. A click beside the card saves, Escape leaves everything as it was. Comments and
the durations of past days are kept for a year. A comment on an entry of a calendar goes by its day
and title: if either changes there, the comment is not shown any more.

**Calendars**, below the week, folds to its heading, and this browser remembers that. If one of them is
not up to date, the heading says so.

There are two ways to get a calendar in. Both keep titles, places and times of the last month
and the year ahead; descriptions, people, links and attachments are not kept.

- **Follow a calendar** takes its address, beginning with `https://` or `webcal://`. It is fetched
  again every hour while the page is open, so it stays up to date. For your own Google calendar
  that is its "Secret address in iCal format"; the page tells where to find it. The sharing link
  of a Google calendar works only if the calendar is public.
- **Import a calendar file** takes an `.ics` file, which Outlook, Google Calendar and most others
  can save; the page tells how. A file is a snapshot: press **Renew** beside the calendar and
  pick a newer file now and then. After 30 days the page marks it as old. Importing never
  replaces anything: a second file of the same name becomes a calendar of its own.

**About following**: `scripts/server.ps1` on your computer asks for the address, over https, and
sends nothing about you with it; no cookies are kept. The other site sees your internet
address, as with any page you open. If it cannot be reached, the last version stays and the page says how old it is. A
"secret address" opens your calendar to everybody who has it: it is kept in `private.json` and
never sent to colleagues. On a work computer ask first, because a script that goes to the
internet may be flagged.

- **Colleagues see nothing of a calendar unless you say so**, beside its name. **Its times as
  Busy** shows busy stretches of the next two months without titles, cut to your working hours,
  so an evening entry is never sent. "Out of office" for a whole day is then a day off, and
  "Working elsewhere" is Home. Tentative entries and those shown as available (Outlook says "Free")
  stay out, and so do whole days that are not marked as busy, such as birthdays. **Its whole days as days off, by name** is for a calendar
  of days off, such as the closing days of your company: colleagues then read the titles.
- **Repeated entries** are worked out for daily, weekly, monthly and yearly rules, with their
  exceptions. If a rule or a time zone is not understood, the page says so when you import.
- Nothing is ever written back to your calendars.

## Outlook calendar (optional, off by default)

Set `SITE_OUTLOOK=1` in `start.bat` to add the busy times of your Outlook calendar to the
page. Get approval first: a script that reads Outlook may be flagged by security tools.

- **What is read**: for the next 14 days, when entries start and end and how they are
  shown (busy, out of office, working elsewhere). Subjects, people, places and text are
  never read, and nothing in Outlook is changed. The code is `scripts/calendar.ps1`, about 100 lines.
- **What leaves your computer**: only entries that touch your working hours, or the hours you
  planned for that very day. Other evenings and weekends are left out before anything is
  sent. This goes by the clock of this computer, so keep it in the time zone set under "About me".
- **What colleagues see**: "Busy" stretches in your week and on your sign, without any
  detail. An all-day "Out of office" entry shows as a day off, and an all-day "Working
  elsewhere" entry as Home. Tentative and available entries are ignored.
- **Only inside your working hours**: a calendar entry in the evening does not put Busy on
  the sign. Your own hours still decide when you are at work.
- **It needs classic Outlook, open**: the calendar is read every five minutes while
  Outlook is running. The site never starts Outlook. The new Outlook cannot be read this
  way. A reading older than 18 hours is not used, and your page says so (to you only).
- **Limits**: only the default calendar of your Outlook profile is read. Dates are passed
  to Outlook in the format of the computer's regional settings; this was tested on one
  computer only.

## Sharing it

Get approval first. An administrator then runs this once, with your own account name:

    netsh http add urlacl url=http://+:8080/ user=DOMAIN\your-account
    netsh advfirewall firewall add rule name="office hours" dir=in action=allow protocol=TCP localport=8080 profile=domain

Set `SITE_SHARE=1` in `start.bat` and start it again. The window prints the link for colleagues.

To undo it:

    netsh http delete urlacl url=http://+:8080/
    netsh advfirewall firewall delete rule name="office hours"

## After a restart

Your data is safe on disk, but the server has to be started again. To do that at logon,
press Win+R, open `shell:startup`, and put a shortcut to `start.bat` there. Set
`SITE_OPEN=0` if you do not want the page to open each time. Security tools may flag
scripts that start at logon, so include this in the approval.

## Updating

If you changed settings at the top of `start.bat`, write them down first: the new files bring their own
`start.bat`. Then close the server window, get the new files, enter your settings again, and double-click
`start.bat`.

- **From a new ZIP**: unblock and extract it. It has a folder of its own, named after the version, such as
  `office-hours-1.0`. Copy everything in it over your folder and let Windows replace the files. If you start it
  where it is instead, you get an empty desk: your `data` folder is still in the old one.
- **With git**: `git pull`. If it refuses because you changed `start.bat`, undo that with
  `git checkout start.bat` first.

Your `data` folder is not touched.

## Your data

Everything is in the `data` folder, beside `start.bat`: `profile.json` for the public page, `private.json` for
your desk, `calendars` for the calendars you imported or follow (one file each; the file of one you
remove is deleted within a minute while the page is open, or the next time you open it), `asks` for the questions with their names (one file each), `backup` for a copy of the page and of
the desk from each day you changed them, and `calendar.json` for the last reading of your
Outlook calendar, if that link is on. Copy the whole folder to move the site to another
computer.

These are plain files, not encrypted: whoever can log on to this computer can read them.
Something you take off the public page stays in the older copies in `backup`.

**The folder is not part of the repository**: it is made at the first start, and `.gitignore` leaves
it out. Keep it out if you publish a copy of your own. Among the things that go past `.gitignore` are
dragging the whole folder onto the GitHub web page, and a data folder that you gave another name in
`start.bat`. A look at `git status` before each commit shows what would go along.

The page holds up to 500 questions. When it is full and a new one arrives, the 50 oldest
closed questions move to `archive` to make room; nothing is deleted, and an agreed talk that
is still to come stays. To put one back,
move its file to `asks`. Only when all 500 are still open does the form refuse new ones.

If you edit `profile.json` by hand, keep it strict JSON: double quotes around every name
and text, no line breaks inside a text. Otherwise the page shows an error until it is fixed.

## For a reviewer

```
.github/workflows/      has GitHub run the checks and publish releases
start.bat               starts the site; its settings are at the top
correct-past-days.bat   only opens the page that corrects past days
LICENSE                 the MIT license
docs/                   this file, the notes of each release in releases/, and the logo in logo/
scripts/                the server and the optional Outlook reader
site/src/               the page
site/tests/             the checks, with invented data
data/                   what you type; made at the first start, not in the repository
```

- `scripts/server.ps1`: the server. `Test-Owner` decides who the owner is, `Send-State` is the only
  place that reads the private file, `Use-Calendar` the only one that reads an imported calendar,
  `Read-Address` the only one that goes to the internet, and `$OpenFields` lists what others get of a question.
- `scripts/calendar.ps1`: the optional Outlook reader.
- `site/src/app.js`: the public page and what both sides share. `site/src/desk.js`: the owner's side.
  `site/src/calendars.js`: calendar files and the schedule; `sharedPart` works out what colleagues get
  of them. Both are sent to the owner only. `site/src/style.css`: the looks.
  `site/src/first-run.json`: what a new public page begins with.
- `site/tests`: the checks described below. The site does not need this folder and never serves it. The ZIP of a
  release leaves it out, like all else that is not needed to run it; the repository has it.

## Checking it after a change

This needs the repository: the ZIP of a release has no checks. Double-click `site\tests\run-tests.bat`. In a few minutes it goes through some 3100 checks: who
may see and change what, the desk, the command box, hours and desk numbers, holidays and leave,
calendar files, correcting past days, editing, a colleague's visit, real clicks and key presses, and visitors that misbehave. It lists
whatever fails.

- **Your data is safe**: the checks start their own server on an unused port, with the invented
  data in `site\tests\sample-data`, in a temporary folder that is removed afterwards. Your site can
  keep running meanwhile.
- **In Firefox as well**, if it is installed: `run-tests.bat -Topic "Hours and schedule in Firefox"` and
  `run-tests.bat -Topic "Desk and themes in Firefox"` run nearly all of it there.
- **On a work computer, ask first**: the page is checked in a hidden Edge window with an empty
  profile of its own, steered over a debugging port. Security tools may flag that.
  `run-tests.bat -NoBrowser` leaves that part out and checks only the server.
- **Not covered**: Safari, desktop alerts, Outlook itself, calendar files other than the invented ones, a real second computer, and the looks.

On GitHub the same checks run by themselves for every branch but `main`, by topic, each topic on a
Windows computer of its own; see `.github/workflows/checks.yml` and the **Actions** tab. So push a change
to a branch of its own, and bring it into `main` once they have passed. In a private repository that
uses up minutes of your GitHub plan.

**A release**: write its notes in `docs/releases`, such as `v1.2.md`, set `VERSION` in `site/src/desk.js` to
`1.2` (the **?** window on the desk shows it), and push the tag `v1.2`. GitHub then
runs all checks and, besides, a large random test of the hours: 252,000 made-up weeks in which entries are
scheduled, answered, changed, moved and undone, and 9,000 months that are planned ahead and lived through, with
rules that have to hold after every step. There are eight kinds of them, such as ordinary days, entries that
share time, or hours typed again and again. The version is published under **Releases** only if both have
passed, with a ZIP that has only what it needs to run: the list is `PACKAGE` in `.github/workflows/release.yml`.
That takes about a quarter of an hour. A fault names its seed and week; see the top of
`site/tests/random-checks.js` for how to look at it again.

Each check names what it expects, so a failure after a change you meant to make shows which
expectation to update, in `server-checks.ps1`, `load-checks.ps1`, `page-checks.js` or
`page-checks.ps1` (clicks and keys).

## If PowerShell is locked down

To check, open PowerShell and run:

    $ExecutionContext.SessionState.LanguageMode

It must say `FullLanguage`. If it says `ConstrainedLanguage`, this server cannot run on
that computer. Do not try to work around it; ask for an approved host instead.

## License

MIT: use it, change it and pass it on as you like, as long as the notice in [LICENSE](../LICENSE) stays
with it. It comes without any warranty.
