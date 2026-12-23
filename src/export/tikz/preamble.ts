/**
 * The LaTeX side of an exported figure: `a2f-tikz.sty`, the style file every figure shares, and the
 * standalone document that compiles one figure on its own.
 */

/** Changes when figures written by one version need a style file of the same version. */
export const STYLE_VERSION = 4;

export const STYLE_FILE = 'a2f-tikz.sty';

/**
 * Commands start with `\atf` (a TeX command name holds no digits). The figure's typeface is selected
 * inside its own pictures only, through `\atf@family`, so the document's fonts stay as they are.
 */
export const STYLE_SOURCE = String.raw`% Styles for figures exported by Agent2Figure (a2f compile --tikz).
% Put this file beside your document and load it once, after your math font packages and before cleveref:
%   \usepackage{a2f-tikz}
%   \input{figure.tikz}
% Works with pdfLaTeX, LuaLaTeX and XeLaTeX. It does not change the fonts of the document
% (one exception: Computer Modern math at exactly a size of the figure, in bp, keeps the figure's design).
% To set figures in another font, before \input (in a group, for one figure):
%   \atfset{font=document}        the font of the text around the figure
%   \atfset{font=document sans}   the sans serif font of the document
%   \atfset{font=times}           or carlito, helvetica; exported is the font the figure was made with
% A label that becomes too wide for its place is made smaller, but not below the figure's smallest
% allowed size; the log names those that still do not fit. \atfset{min size=6} lets them shrink to 6bp;
% overflow=warn only names them, and overflow=off does neither.
% To say something else in a label, with the references and macros of your document, before \input:
%   \atfrelabel{encoder/2}{Encoder (\S\ref{sec:encoder})}
% The name of each label stands beside it in the figure's file: a2f label={encoder/2}{...}. The lines of
% one that wraps are encoder/2.1, encoder/2.2, ...; a name that is gone after a new export is reported.
% The new text keeps the place, size, weight and color of the old one. Babel's shorthands ("a) work in it
% after \begin{document}.
% To change a color of the figure, by its name in the figure's file, or the style of an outline:
%   \atfrecolor{a2fPrimaryFill}{teal!20}
%   \atfrestyle{encoder}{dashed, line width=1pt}   one block or arrow, by its name in the spec
%   \atfrestyle{every panel}{draw=gray}            or every block, module, edge, flow, ...
% fill=<color> replaces a gradient, and fill=none or shade=none leaves a block empty. A legend sample changes with
% the blocks or arrows it stands for while they still look alike; by itself, it is legend/1, legend/2, ...
% A color with two uses has one name: a2fEdgeCond may also outline blocks, and \atfrestyle{every cond}
% changes the arrows alone. Blocks drawn in several parts (the 3D shapes) have nothing to restyle.
% All of these last until the end of the group, so inside a figure environment they change one figure.
% To link to a block from the text (with hyperref), by its name in the spec and a prefix for each figure:
%   \atfset{targets=fig1} ... \hyperlink{fig1:encoder}{the encoder}
% Under French or Turkish with pdfLaTeX, write \hyperlink{fig1\string:encoder}{...}: babel turns the : into spacing.
% With TikZ's external library, a change of these settings needs \tikzset{external/force remake}.
\NeedsTeXFormat{LaTeX2e}
\ProvidesPackage{a2f-tikz}[2026/12/15 v${STYLE_VERSION} Agent2Figure TikZ figures]
\RequirePackage{iftex}
\RequirePackage{tikz}
\usetikzlibrary{babel,calc}
\RequirePackage{amsmath}
\@ifundefined{mathbb}{\RequirePackage{amsfonts}}{}
\newcommand\atf@symbols{}
\@ifpackageloaded{unicode-math}{% amssymb does not load after it, and few of its fonts have these symbols
  \newcommand\atf@ams[4]{\def#1{#2{\text{\usefont{U}{#3}{m}{n}\char"#4}}}}% {command}{class}{font}{code}
  \renewcommand\atf@symbols{%
    \atf@ams\leadsto\mathrel{msa}{20}\atf@ams\bumpeq\mathrel{msa}{6C}%
    \atf@ams\lessapprox\mathrel{msa}{2F}\atf@ams\gtrapprox\mathrel{msa}{27}%
    \atf@ams\circlearrowleft\mathrel{msa}{09}\atf@ams\circlearrowright\mathrel{msa}{08}%
    \atf@ams\square\mathord{msa}{03}\atf@ams\blacksquare\mathord{msa}{04}%
    \atf@ams\lozenge\mathord{msa}{06}\atf@ams\blacklozenge\mathord{msa}{07}%
    \atf@ams\triangledown\mathord{msa}{4F}\atf@ams\blacktriangle\mathord{msa}{4E}%
    \atf@ams\blacktriangledown\mathord{msa}{48}\atf@ams\bigstar\mathord{msa}{46}%
    \atf@ams\checkmark\mathord{msa}{58}\atf@ams\Finv\mathord{msb}{60}%
    \def\diamond{\mathbin{\text{\usefont{OMS}{cmsy}{m}{n}\char"05}}}}}%
  {\@ifundefined{triangleq}{\RequirePackage{amssymb}}{}}
\@ifundefined{ding}{\RequirePackage{pifont}}{}
% Double-struck small letters and digits, which amssymb lacks, in the form MathJax draws them: \mathbb{1}
% and \mathbb{h} from dsfont, the others from bbold. Without the font: bold letters, and a warning.
\newcommand\atf@doublestruck[2]{\text{\usefont{U}{#1}{m}{n}#2}}
\newcommand\atf@boldinstead[2]{%
  \PackageWarning{a2f-tikz}{The font package #1 is not installed: a double-struck #2 is drawn bold}\mathbf{#2}}
\IfFileExists{Udsrom.fd}{\def\atfds{\atf@doublestruck{dsrom}}}{\def\atfds{\atf@boldinstead{doublestroke}}}
\IfFileExists{Ubbold.fd}{\def\atfbbold{\atf@doublestruck{bbold}}}{\def\atfbbold{\atf@boldinstead{bbold}}}
% \llap, \rlap and \vcenter of a formula hold math, as MathJax reads them
\newcommand\atfllap[1]{\mathpalette\atf@llap{#1}}\newcommand\atf@llap[2]{\llap{$\m@th#1#2$}}
\newcommand\atfrlap[1]{\mathpalette\atf@rlap{#1}}\newcommand\atf@rlap[2]{\rlap{$\m@th#1#2$}}
\newcommand\atfvcenter[1]{\mathpalette\atf@vcenter{#1}}\newcommand\atf@vcenter[2]{\vcenter{\hbox{$\m@th#1#2$}}}
% \newcommand and \renewcommand in a formula define the command for that label alone, as MathJax does
\newcommand\atfnewcommand[1]{\let#1\relax\newcommand#1}

% ---- Typefaces: the ones Agent2Figure measured the labels with, or their LaTeX twins ----
\newcommand\atf@missing[2]{%
  \PackageWarning{a2f-tikz}{The font #1 is not installed: figures use \@backslashchar#2family
    instead, and labels may be wider or narrower than their boxes}}
\newcommand\atf@fallback[2]{% code is then scaled to its columns
  \def#1{\atf@docfont\atf@s{\csname#2default\endcsname}\atf@s\let\atf@fitmono\atf@scalemono}}
\newcommand\atf@declarefamily[7]{% \command{encoding}{family}{regular}{bold}{italic}{bold italic}
  \DeclareFontFamily{#2}{#3}{}%
  \atf@shape{#3}{m}{n}{#4}\atf@shape{#3}{b}{n}{#5}\atf@shape{#3}{m}{it}{#6}\atf@shape{#3}{b}{it}{#7}%
  \DeclareFontShape{#2}{#3}{bx}{n}{<->ssub*#3/b/n}{}%
  \DeclareFontShape{#2}{#3}{bx}{it}{<->ssub*#3/b/it}{}%
  \def#1{\fontencoding{#2}\fontfamily{#3}\selectfont}}
\iftutex
  % Declared straight to LaTeX: loading fontspec would change the fonts of a document without it
  % With -- and paired quotes as dashes and quotation marks, for text the document puts in a label
  \ifluatex\def\atf@mode{mode=node;+tlig;}\else\def\atf@mode{mapping=tex-text;}\fi
  \newcommand\atf@shape[4]{\DeclareFontShape{TU}{#1}{#2}{#3}{<->\string"[#4]:\atf@mode script=latn;+kern;+liga\string"}{}}
  \newcommand\atf@newfont[7]{% \command{family}{regular}{bold}{italic}{bold italic}{fallback}
    \suppressfontnotfounderror=1
    \font\atf@test="[#3]"\relax
    \suppressfontnotfounderror=0
    \ifx\atf@test\nullfont
      \if\relax#7\relax\else\atf@missing{#3}{#7}\atf@fallback#1{#7}\fi
    \else
      \atf@declarefamily#1{TU}{#2}{#3}{#4}{#5}{#6}%
    \fi}
  \atf@newfont\atf@carlito{atfcarlito}{Carlito-Regular.ttf}{Carlito-Bold.ttf}{Carlito-Italic.ttf}{Carlito-BoldItalic.ttf}{sf}
  \atf@newfont\atf@times{atftimes}{texgyretermes-regular.otf}{texgyretermes-bold.otf}{texgyretermes-italic.otf}{texgyretermes-bolditalic.otf}{rm}
  \atf@newfont\atf@helvetica{atfhelvetica}{texgyreheros-regular.otf}{texgyreheros-bold.otf}{texgyreheros-italic.otf}{texgyreheros-bolditalic.otf}{sf}
  \atf@newfont\atf@lmr{atflmr}{lmroman10-regular.otf}{lmromandemi10-regular.otf}{lmroman10-italic.otf}{lmromandemi10-oblique.otf}{}
  \atf@newfont\atf@lmss{atflmss}{lmsans10-regular.otf}{lmsans10-bold.otf}{lmsans10-oblique.otf}{lmsans10-boldoblique.otf}{}
  \ifluatex\def\atf@mode{mode=node;}\else\def\atf@mode{}\fi % code stays as it is
  \atf@newfont\atf@mono{atfmono}{DejaVuSansMono.ttf}{DejaVuSansMono-Bold.ttf}{DejaVuSansMono-Oblique.ttf}{DejaVuSansMono-BoldOblique.ttf}{tt}
\else
  \@ifundefined{T@T1}{\input{t1enc.def}}{}
  \newcommand\atf@newfont[3]{% \command{family}{fallback}
    \IfFileExists{T1#2.fd}{\def#1{\fontencoding{T1}\fontfamily{#2}\selectfont}}{%
      \IfFileExists{t1#2.fd}{\def#1{\fontencoding{T1}\fontfamily{#2}\selectfont}}%
        {\atf@missing{#2}{#3}\atf@fallback#1{#3}}}}
  % Called Carlito-TLF before October 2022 (TeX Live 2021)
  \def\atf@s{Crlt-TLF}%
  \IfFileExists{T1Crlt-TLF.fd}{}{\IfFileExists{T1Carlito-TLF.fd}{\def\atf@s{Carlito-TLF}}{}}
  \expandafter\atf@newfont\expandafter\atf@carlito\expandafter{\atf@s}{sf}
  \atf@newfont\atf@times{qtm}{rm}
  \atf@newfont\atf@helvetica{qhv}{sf}
  \atf@newfont\atf@mono{DejaVuSansMono-TLF}{tt}
  \def\atf@encoding{T1}
  \newcommand\atf@shape[4]{\DeclareFontShape{\atf@encoding}{#1}{#2}{#3}{<->#4}{}}
  \IfFileExists{t1lmr.fd}{%
    \atf@declarefamily\atf@lmr{T1}{atflmr}{ec-lmr10}{ec-lmb10}{ec-lmri10}{ec-lmbo10}%
    \atf@declarefamily\atf@lmss{T1}{atflmss}{ec-lmss10}{ec-lmssbx10}{ec-lmsso10}{ec-lmssbo10}%
    % Their symbols: the multiplication sign, the middle dot
    \def\atf@encoding{TS1}%
    \atf@declarefamily\atf@s{TS1}{atflmr}{ts1-lmr10}{ts1-lmb10}{ts1-lmri10}{ts1-lmbo10}%
    \atf@declarefamily\atf@s{TS1}{atflmss}{ts1-lmss10}{ts1-lmssbx10}{ts1-lmsso10}{ts1-lmssbo10}%
    \@ifundefined{DeclareEncodingSubset}{}{%
      \DeclareEncodingSubset{TS1}{atflmr}{0}\DeclareEncodingSubset{TS1}{atflmss}{0}}}{}
\fi
\let\atf@family\atf@carlito

% ---- Choosing the typeface ----
% babel's Turkish makes = (character 61) active
\newcommand\atfset{\begingroup\catcode61=12 \atf@set}
\newcommand\atf@set[1]{\endgroup\pgfqkeys{/atf}{#1}}
\pgfkeys{/atf/font/.code={\atf@iffont{#1}{\def\atf@choice{#1}}}}
\newcommand\atf@choice{exported}
\newcommand\atf@iffont[2]{\@ifundefined{atf@font@#1}{\PackageError{a2f-tikz}{Unknown figure font '#1'}%
  {Use exported, carlito, times, helvetica, document or document sans.}}{#2}}
\newcommand\atf@usefont[1]{\atf@iffont{#1}{\@nameuse{atf@font@#1}}}
\@namedef{atf@font@exported}{\atf@usefont\atf@exported}
\@namedef{atf@font@carlito}{\let\atf@family\atf@carlito\atf@measured{0.69}}
\@namedef{atf@font@times}{\let\atf@family\atf@times\atf@measured{1}}
\@namedef{atf@font@helvetica}{\let\atf@family\atf@helvetica\atf@measured{1}}
\@namedef{atf@font@document}{\atf@usedocument\f@family}
\@namedef{atf@font@document sans}{\atf@usedocument\sfdefault}
\newcommand\atf@usedocument[1]{%
  \atf@docfont\atf@family{#1}\iftutex\ifx\atf@enc\atf@to\else\atf@bitfont\fi\fi
  \atf@docfont\atf@mono{\ttdefault}\let\atf@fitmono\atf@scalemono
  \@ifundefined{atf@lmr}{}{\ifx\atf@family\atf@lmr\atf@narrowdot\fi}%
  \@ifundefined{atf@lmss}{}{\ifx\atf@family\atf@lmss\atf@narrowdot\fi}}
% Latin Modern's middle dot is three times as wide as that of other fonts
\let\atf@dot\textperiodcentered
\newcommand\atf@narrowdot{%
  \def\textperiodcentered{\hbox to 0.278\dimexpr\f@size pt\relax{\hss\atf@dot\hss}}%
  \iftutex\catcode"B7=13 \begingroup\lccode126="B7 \lowercase{\endgroup\def~}{\textperiodcentered}\fi}
% \atf@docfont{<command>}{<family>}: <command> selects a font of the document. The old encoding OT1
% has no < > | " and few accented letters, and LGR is Greek: there the family is used in T1, if it
% exists in T1. Computer Modern becomes Latin Modern, the same letters.
\newcommand\atf@docfont[2]{%
  \edef\atf@enc{\f@encoding}\edef\atf@fam{#2}%
  \@ifundefined{atf@to@\f@encoding}{}{%
    \atf@tryfont{#2}\@ifundefined{atf@lm@#2}{}{\atf@tryfont{\@nameuse{atf@lm@#2}}}%
    \iftutex\@ifundefined{\atf@enc/\atf@fam/m/n}{\atf@tryfont{lmr}}{}\fi}% as LaTeX itself falls back
  \@ifundefined{atf@own@\atf@enc/\atf@fam}%
    {\edef#1{\noexpand\fontencoding{\atf@enc}\noexpand\fontfamily{\atf@fam}\noexpand\selectfont}}%
    {\expandafter\let\expandafter#1\csname atf@own@\atf@enc/\atf@fam\endcsname}}
\newcommand\atf@tryfont[1]{%
  \begingroup\let\f@encoding\atf@to\edef\f@family{#1}\try@load@fontshape\endgroup
  \@ifundefined{\atf@to/#1/m/n}{}{\let\atf@enc\atf@to\edef\atf@fam{#1}}}
% With \usepackage[T1]{fontenc} (the NeurIPS template) LuaLaTeX and XeLaTeX may have to use an 8-bit
% font, which has no character U+2013: here it becomes \textendash, as pdfLaTeX makes it
\newcommand\atf@bitfont{%
  \def\DeclareUnicodeCharacter##1##2{\ifnum"##1>127 \catcode"##1=13
    \begingroup\lccode126="##1 \lowercase{\endgroup\def~}{##2}\fi}%
  \edef\atf@next{\catcode64=\the\catcode64\relax}\makeatletter
  \@for\atf@s:=t1,ts1\do{\InputIfFileExists{\atf@s enc.dfu}{}{}}\atf@next
  \DeclareUnicodeCharacter{2026}{\textellipsis}}
\iftutex\def\atf@to{TU}\else\def\atf@to{T1}\fi
\@namedef{atf@to@OT1}{}
\@namedef{atf@to@LGR}{}
\@namedef{atf@to@T1}{}
\@namedef{atf@to@TU}{}
\@namedef{atf@lm@cmr}{lmr}
\@namedef{atf@lm@cmss}{lmss}
\@namedef{atf@lm@cmtt}{lmtt}
% Latin Modern has wider letters in small sizes and a wide bold, and labels were measured with
% neither: here the 10pt design serves every size, with a bold of normal width.
\@ifundefined{atf@lmr}{}{\expandafter\let\csname atf@own@\atf@to/lmr\endcsname\atf@lmr}
\@ifundefined{atf@lmss}{}{\expandafter\let\csname atf@own@\atf@to/lmss\endcsname\atf@lmss}
% Code: another typewriter font is scaled until a character is as wide as the figure's was. The second
% step is for fonts whose letters have another design at the new size.
\newdimen\atf@column
\let\atf@fitmono\relax
\newcommand\atf@scalemono{\atf@scalestep\atf@scalestep}
\newcommand\atf@scalestep{%
  % \font@name and not \font: TikZ reads the font of a node while \nullfont is current; 48 is the code of 0
  \edef\atf@s{\strip@pt\dimexpr\f@size pt*\atf@column/\fontcharwd\font@name48\relax}%
  \atf@size{\strip@pt\dimexpr\atf@s pt*800/803\relax}}

% ---- Math: Computer Modern as the figure was measured with, its 10pt design at every size ----
% LaTeX sets small math in wider designs (cmmi7) and never shrinks large operators. Inside a figure
% the font shapes below point at the 10pt design instead. A document with other math fonts does not
% use these shapes, and keeps its own math in the figure.
\newcommand\atf@designs{}
\newcommand\atf@adddesign[4]{% {encoding}{family}{series/shape}{font file}
  \begingroup
    \def\f@encoding{#1}\def\f@family{#2}\try@load@fontshape
  \endgroup
  \@ifundefined{#1+#2}{}{\@ifundefined{#1/#2/#3}{}{%
    \@ifundefined{#1+atf#2}{\DeclareFontFamily{#1}{atf#2}{}}{}%
    \atf@declare{#1}{atf#2}#3\@nil{#4}%
    \g@addto@macro\atf@designs{\atf@usedesign{#1}{#2}{#3}}}}}
\def\atf@declare#1#2#3/#4\@nil#5{\DeclareFontShape{#1}{#2}{#3}{#4}{<->#5}{}}
\newcommand\atf@usedesign[3]{%
  \expandafter\let\csname #1/#2/#3\expandafter\endcsname\csname #1/atf#2/#3\endcsname}
\atf@adddesign{OT1}{cmr}{m/n}{cmr10}
\atf@adddesign{OT1}{cmr}{bx/n}{cmbx10}
\atf@adddesign{OML}{cmm}{m/it}{cmmi10}
\atf@adddesign{OML}{cmm}{b/it}{cmmib10}
\atf@adddesign{OMS}{cmsy}{m/n}{cmsy10}
\atf@adddesign{OMS}{cmsy}{b/n}{cmbsy10}
\atf@adddesign{OMX}{cmex}{m/n}{cmex10}
\atf@adddesign{U}{msa}{m/n}{msam10}
\atf@adddesign{U}{msb}{m/n}{msbm10}
\IfFileExists{omllmm.fd}{%
  \atf@adddesign{OT1}{lmr}{m/n}{rm-lmr10}
  \atf@adddesign{OT1}{lmr}{bx/n}{rm-lmbx10}
  \atf@adddesign{OML}{lmm}{m/it}{lmmi10}
  \atf@adddesign{OML}{lmm}{b/it}{lmmib10}
  \atf@adddesign{OMS}{lmsy}{m/n}{lmsy10}
  \atf@adddesign{OMS}{lmsy}{b/n}{lmbsy10}
  \atf@adddesign{OMX}{lmex}{m/n}{lmex10}}{}

% ---- Characters ----
% Languages and packages give characters a second meaning: a space before : in French and before % in
% Spanish, other quotes. A label says what it draws, so inside a figure each character is only itself.
\newcommand\atf@plainchars{%
  \@ifundefined{languageshorthands}{}{\languageshorthands{none}}%
  \@ifundefined{NoAutoSpacing}{}{\NoAutoSpacing}%
  \@ifundefined{languagename}{}{\@nameuse{no\languagename @punctuation}}% polyglossia
  \@ifundefined{decimalpoint}{}{\decimalpoint}%
  \@ifundefined{percentsign}{}{\let\%\percentsign}%
  \@ifundefined{lslash}{}{\let\l\lslash\let\L\Lslash}% Catalan
  \@ifundefined{DisableQuotes}{}{\DisableQuotes}% csquotes
  \atf@plainmath{58}{"303A}\atf@plainmath{44}{"613B}% the colon and the comma%
  \tikzset{handle active characters in code=false}}% nodes keep the plain characters TikZ has set
% Undoes a math character that runs a command (mathtools' centercolon, icomma)
\newcommand\atf@plainmath[2]{%
  \ifnum\iftutex\Umathcodenum#1=\ifluatex16777216 \else2097151 \fi\else\mathcode#1="8000 \fi\mathcode#1=#2\relax\fi}
% LuaLaTeX and XeLaTeX write an accented letter as the letter and a combining mark. Where the font has
% no such mark (Carlito), TeX sets the accent from the mark that stands alone, unless the engine found
% one glyph for both: then the pair is as wide as the letter (z with a circumflex, but not x).
\iftutex
  \let\atf@unicodeaccent\add@unicode@accent
  \newcommand\atf@under[2]{\leavevmode{\o@lign{#1\crcr\hidewidth#2\hidewidth\crcr}}}
  \newcommand\atf@accent[2]{% {"combining mark}{letter}
    \ifnum#1="0332 \atf@under{#2}{\vbox to.2ex{\hbox{\char"AF}\vss}}% few fonts place this one
    \else\iffontchar\font#1
      % In a monospace font the mark has a width of its own
      \setbox\z@\hbox{#2}\setbox\tw@\hbox{\atf@unicodeaccent{#1}{#2}}%
      \ifdim\wd\tw@>\wd\z@\leavevmode\hbox to\wd\z@{\unhbox\tw@\hss}\else\atf@unicodeaccent{#1}{#2}\fi
    \else\ifnum#1="0323 \atf@under{#2}{.}%
    \else\ifnum#1>"0323 \leavevmode{\ooalign{#2\crcr\hidewidth\char\ifnum#1="0327 "B8\else"02DB\fi\hidewidth\crcr}}%
    \else
      \setbox\z@\hbox{#2}\setbox\tw@\hbox{\tracinglostchars\z@\atf@unicodeaccent{#1}{#2}}%
      \ifdim\wd\tw@>\wd\z@
        \accent\ifcase\numexpr#1-"0300\relax
          "60\or"B4\or"02C6\or"02DC\or"AF\or\or"02D8\or"02D9\or"A8\or\or"02DA\or"02DD\or"02C7\fi\space#2%
      \else\leavevmode\unhbox\tw@\fi
    \fi\fi\fi\fi}
\fi

% ---- Text ----
% \atffont{<size>}: the figure's typeface, upright and in regular weight, at <size> bp. Math scripts
% shrink as TeX shrinks them, but never below \atf@scriptmin.
\newcommand\atf@scriptmin{5}
% Set for each label and only inside it: another figure may shrink scripts further at the same size.
\newcommand\atf@mathsizes[1]{%
  \pgfmathsetmacro\atf@s{1.00375*max(min(\atf@scriptmin,#1),0.707*#1)}%
  \pgfmathsetmacro\atf@ss{1.00375*max(min(\atf@scriptmin,#1),0.5*#1)}%
  \expandafter\edef\csname S@\f@size\endcsname{%
    \gdef\noexpand\tf@size{\f@size}\gdef\noexpand\sf@size{\atf@s}\gdef\noexpand\ssf@size{\atf@ss}%
    \noexpand\math@fontstrue}%
  \ifx\atf@lastmin\atf@scriptmin\else
    \global\let\atf@lastmin\atf@scriptmin
    \gdef\glb@currsize{}%
  \fi}
\let\atf@lastmin\relax
% Rows of a formula are spaced for the size of its font, not for that of the document.
% So are the spaces after a script and around a fraction: TeX's 0.5pt and 1.2pt, for 10pt type. The
% boxes of \colorbox and \fcolorbox take MathJax's padding and frame, 5px and 2px at 16px a font.
\newcommand\atf@size[1]{\fontsize{#1bp}{1.2\dimexpr#1bp\relax}\selectfont\atf@mathsizes{#1}\jot=0.3\dimexpr#1bp\relax
  \scriptspace=0.05\dimexpr#1bp\relax \nulldelimiterspace=0.12\dimexpr#1bp\relax \atf@scriptspaces
  \def\atf@em{#1bp}\arrayrulewidth=0.067\dimexpr#1bp\relax \fboxsep=0.3125\dimexpr#1bp\relax \fboxrule=0.125\dimexpr#1bp\relax}
\newcommand\atf@em{10bp}
\newcommand\atf@paperboxes{}
\newcommand\atfboxed[1]{\atffbox{$\displaystyle#1$}}% as MathJax defines \boxed
\newcommand\atffbox[1]{{\fboxsep=0.2\dimexpr\atf@em\relax \fboxrule=0.067\dimexpr\atf@em\relax \fbox{#1}}}% MathJax's padding and line
% LuaTeX keeps the space after a script for each math style, copied from \scriptspace when a math size is
% set up, and LaTeX sets one up globally. So a label sets all eight, and each figure gives the paper back
% its own when it ends: a formula of the paper set after a figure keeps its spacing.
\ifdefined\Umathspaceafterscript
  \newcommand\atf@eachstyle[1]{#1\displaystyle#1\crampeddisplaystyle#1\textstyle#1\crampedtextstyle
    #1\scriptstyle#1\crampedscriptstyle#1\scriptscriptstyle#1\crampedscriptscriptstyle}
  \newcommand\atf@scriptspace[1]{\Umathspaceafterscript#1=\scriptspace}
  \newcommand\atf@keepscriptspace[1]{\global\Umathspaceafterscript#1=\the\Umathspaceafterscript#1\relax}
  \newcommand\atf@scriptspaces{\atf@eachstyle\atf@scriptspace}
  \newcommand\atf@keepscriptspaces{\xdef\atf@paperscriptspaces{\atf@eachstyle\atf@keepscriptspace}}
\else
  \let\atf@scriptspaces\relax \let\atf@keepscriptspaces\relax
\fi
\let\atf@paperscriptspaces\relax
\newcommand\atffont[1]{\atf@family\mdseries\upshape\atf@size{#1}}
\newcommand\atf@ellipsis{0.69}
% The spacing LaTeX starts with, which the labels were measured in: a class may have none between lines
% (IEEEtran), a thesis twice as much, and many papers tighten their own formulas.
\newcommand\atf@plainspacing{%
  \def\baselinestretch{1}\def\arraystretch{1}\arraycolsep=5\p@ \let\CT@arc@\relax % colortbl's color for rules
  \lineskip=\p@ \lineskiplimit=\z@
  \thinmuskip=3mu \medmuskip=4mu plus 2mu minus 4mu \thickmuskip=5mu plus 5mu
  \nulldelimiterspace=1.2\p@ \delimitershortfall=5\p@ \delimiterfactor=901
  \scriptspace=0.5\p@ \mathsurround=\z@ \everymath{}}
% What a label needs besides its font. A space after a period is no wider than any other.
\newcommand\atf@setup{%
  \mathversion{normal}%
  \atf@designs
  \frenchspacing
  \atf@plainspacing
  \atf@plainchars
  \atf@symbols
  \def\maketag@@@##1{\hbox{\m@th##1}}% \eqref in the font of the label
  \providecommand\mathscr[1]{\text{\usefont{U}{rsfs}{m}{n}##1}}%
  \iftutex\let\add@unicode@accent\atf@accent\fi}
% The thin space and the ellipsis as wide as the figure's own fonts draw them
\newcommand\atf@measured[1]{%
  \def\atf@ellipsis{#1}%
  \def\,{\ifmmode\mskip\thinmuskip\else\kern0.2em\relax\fi}%
  \iftutex\else
    \def\textellipsis{\hbox to \atf@ellipsis\dimexpr\f@size pt\relax{\hss.\hss.\hss.\hss}}%
  \fi}
\newcommand\atfmono[1]{\let\textperiodcentered\atf@dot\atf@mono\mdseries\upshape\atf@size{#1}\atf@column=0.602\dimexpr#1bp\relax\atf@fitmono}
% Sub- and superscripts outside math: \atfsub{<size>}{<text>}; \atfscript{<rise>}{<size>}{<text>}
\newcommand\atfscript[3]{\raisebox{#1bp}[0pt][0pt]{\atf@size{#2}#3}}
\newcommand\atfsub[2]{\raisebox{-0.16\dimexpr\f@size pt\relax}[0pt][0pt]{\atf@size{#1}#2}}
\newcommand\atfsup[2]{\raisebox{0.36\dimexpr\f@size pt\relax}[0pt][0pt]{\atf@size{#1}#2}}
% A superscript over a subscript, from one point on
\newcommand\atfstack[2]{\leavevmode\setbox\z@\hbox{#1}\setbox\tw@\hbox{#2}%
  \ifdim\wd\z@>\wd\tw@\rlap{\box\tw@}\box\z@\else\rlap{\box\z@}\box\tw@\fi}
% A circumflex or tilde standing alone
\iftutex
  \newcommand\atfhat{\symbol{"02C6}}
  \newcommand\atftilde{\symbol{"02DC}}
  % Not \symbol{"60}: the font's TeX ligatures would make that a quote
  \newcommand\atfgrave{\textasciigrave}
\else
  \newcommand\atfhat{\^{}}
  \newcommand\atftilde{\~{}}
  % From the label's own font: \textasciigrave is a TS1 character, which its fonts may lack
  \newcommand\atfgrave{\`{}}
\fi
% Colors of a formula that one sees through (rgba, #rrggbbaa), as in the SVG, and opaque ones inside
% those. \atfopacity{<a>} holds to the end of the group, like \color; \atftextcolor{<a>}{<color>}{<text>}
% is \textcolor; \atfclearbox{<a>}{<color>}{<text>} is \colorbox; \atfclearframebox{<frame>}{<a>}{<b>}
% {<color>}{<text>} is \fcolorbox, its frame at opacity <a> and its background at <b>. A color is
% [HTML]{<hex>} or {<name>}. The opacity of the enclosing group comes back after it: at first that of the
% label's text.
\newcommand\atf@alpha{\atf@textalpha}
\newcommand\atf@textalpha{1}% the text opacity of the node: TikZ clears its own before the text
\newcommand\atf@setalpha[1]{\def\atf@alpha{#1}\pgfsetfillopacity{#1}\pgfsetstrokeopacity{#1}}
\newcommand\atfopacity[1]{%
  \@ifundefined{atf@back@\atf@alpha}{\expandafter\xdef\csname atf@back@\atf@alpha\endcsname{\noexpand\atf@setalpha{\atf@alpha}}}{}%
  \expandafter\aftergroup\csname atf@back@\atf@alpha\endcsname
  \atf@setalpha{#1}}
\newcommand\atftextcolor[3]{\textcolor#2{\atfopacity{#1}#3}}
\newcommand\atfclearbox[3]{\hbox{\sbox\z@{\kern\fboxsep#3\kern\fboxsep}%
  \@tempdima=\dimexpr\ht\z@+\fboxsep\relax \@tempdimb=\dimexpr\dp\z@+\fboxsep\relax
  \rlap{\atfopacity{#1}\color#2\vrule width\wd\z@ height\@tempdima depth\@tempdimb}%
  \vrule width\z@ height\@tempdima depth\@tempdimb\box\z@}}
% The background reaches under the frame, as in the SVG.
\newcommand\atfclearframebox[5]{\hbox{\sbox\tw@{\advance\fboxsep\fboxrule\atfclearbox{#3}{#4}{#5}}%
  \rlap{\copy\tw@}\hbox{\atfopacity{#2}\color#1% four rules that do not overlap, or their corners would show
    \vrule width\fboxrule height\ht\tw@ depth\dp\tw@
    \rlap{\vrule width\dimexpr\wd\tw@-2\fboxrule\relax height\ht\tw@ depth\dimexpr\fboxrule-\ht\tw@\relax}%
    \vrule width\dimexpr\wd\tw@-2\fboxrule\relax height\dimexpr\fboxrule-\dp\tw@\relax depth\dp\tw@
    \vrule width\fboxrule height\ht\tw@ depth\dp\tw@}}}
% One column of monospace text holding a character of another font
\newcommand\atfcell[1]{\hbox to \atf@column{\hss#1\hss}}

% ---- What the document changes in a figure ----
% Each command stores its second argument under the name in the first, until the end of the group.
% \atf@find{<command>}{<name>}{<code>} looks the name up and runs <code> if it is there, with the
% argument in \atf@found.
% A new change counts as unused until a figure after it uses it, even if one before used that name. The
% same change again does not: beamer runs a frame once for each of its slides.
\newcommand\atf@store[3]{%
  \edef\atf@new{\unexpanded{#3}}% keeps a # in it
  \expandafter\let\csname atf@#1@\detokenize{#2}\endcsname\atf@new
  \expandafter\ifx\csname atf@last@#1@\detokenize{#2}\endcsname\atf@new\else
    \expandafter\global\expandafter\let\csname atf@last@#1@\detokenize{#2}\endcsname\atf@new
    \@ifundefined{atf@known@#1@\detokenize{#2}}{\xdef\atf@stored{\atf@stored{{#1}{\detokenize{#2}}}}}{}%
    \expandafter\gdef\csname atf@known@#1@\detokenize{#2}\endcsname{}%
  \fi}
\newcommand\atf@stored{}
\newcommand\atf@find[3]{\edef\atf@key{#1@\detokenize{#2}}%
  \@ifundefined{atf@\atf@key}{}{%
    \expandafter\gdef\csname atf@known@\atf@key\endcsname{used}%
    \expandafter\let\expandafter\atf@found\csname atf@\atf@key\endcsname#3}}
\newcommand\atfrelabel{\atf@store{relabel}}
\newcommand\atfrecolor{\atf@plainly{recolor}}
\newcommand\atfrestyle{\atf@plainly{restyle}}
% Colors and options are code: babel's active characters (= in Turkish, ! in French) are plain in them
\newcommand\atf@plainly[1]{\begingroup
  \@makeother\=\@makeother\!\@makeother\:\@makeother\;\@makeother\"\@makeother\'\@makeother\-\@makeother\<\@makeother\>%
  \atf@plainargs{#1}}
\newcommand\atf@plainargs[3]{\endgroup\atf@store{#1}{#2}{#3}}
\newcommand\atf@unused[2]{\expandafter\ifx\csname atf@known@#1@#2\endcsname\@empty
  \PackageWarningNoLine{a2f-tikz}{\@backslashchar atf#1{#2} changed nothing: no figure after it
    uses that name}\fi}
\AtEndDocument{\@ifundefined{tikzexternalrealjob}{% else figures may come from files made before
  \expandafter\@tfor\expandafter\atf@s\expandafter:\expandafter=\atf@stored\do{\expandafter\atf@unused\atf@s}}{}}

% \atfcolor{<name>}{<hex>}: a color of the figure
\newcommand\atfcolor[2]{\definecolor{#1}{HTML}{#2}%
  \atf@find{recolor}{#1}{\edef\atf@next{\noexpand\colorlet{#1}{\unexpanded\expandafter{\atf@found}}}\atf@next}}
% The options for an outline, after its own. A flat color replaces the gradient of a block.
% shade=none or fill=none leaves the outline empty, whether it is filled with a gradient or with one color.
% A change that widens the line makes its arrowheads grow with it (\atf@grow).
\newcommand\atf@restyle[1]{\atf@find{restyle}{#1}{%
  \let\atf@fill\tikz@fillcolor
  \let\tikz@fillcolor\pgfutil@empty
  \edef\atf@width{\the\pgflinewidth}%
  \tikzset{shade/none/.code=\tikz@addmode{\tikz@mode@shadefalse\tikz@mode@fillfalse},
    fill/.add code={}{\def\atf@t{##1}\ifx\atf@t\tikz@nonetext\tikz@addmode{\tikz@mode@shadefalse}\fi}}%
  \edef\atf@next{\noexpand\tikzset{\unexpanded\expandafter{\atf@found}}}\atf@next
  \ifx\tikz@fillcolor\pgfutil@empty \let\tikz@fillcolor\atf@fill\else\tikzset{shade=false}\fi
  \ifdim\pgflinewidth>\atf@width\relax\def\atf@grow{1}\fi}}
\def\atf@grow{0}

% The sample of a legend entry changes with what it stands for: {every ...}{names}{name of the entry}.
% It changes only while all of them still look alike: none of them, or each the same, has a restyle of its own.
\newif\ifatf@alike
\newcommand\atf@restylelegend[3]{%
  \let\atf@common\@undefined \atf@aliketrue
  \@for\atf@s:=#2\do{%
    \expandafter\let\expandafter\atf@next\csname atf@restyle@\detokenize\expandafter{\atf@s}\endcsname
    \ifx\atf@common\@undefined \let\atf@common\atf@next \let\atf@one\atf@s\fi
    \ifx\atf@common\atf@next\else\atf@alikefalse\fi}%
  % Only when what the entry stands for still looks alike: the shared restyles, then their common own one
  \ifatf@alike
    \@for\atf@s:=#1\do{\expandafter\atf@restyle\expandafter{\atf@s}}%
    \ifx\atf@common\@undefined\else\expandafter\atf@restyle\expandafter{\atf@one}\fi
  \fi
  \atf@restyle{#3}}

% A new text is typeset in place of the figure's own, which is read but never typeset.
\newcommand\atf@findtext[1]{\atf@find{relabel}{#1}{\let\atf@text\atf@found\let\tikz@do@fig\atf@replace}}
% TikZ calls \tikz@do@fig after the opening brace of the text, so the text ends at an unmatched brace
\let\atf@do@fig\tikz@do@fig
\newcommand\atf@replace{\let\tikz@do@fig\atf@do@fig\expandafter\atf@replacetext\expandafter{\iffalse}\fi}
\newcommand\atf@replacetext[1]{%
  \atf@do@fig
  \@ifundefined{languageshorthands}{}{\languageshorthands{\languagename}}% as around the figure
  \ifx\atf@paperencoding\@undefined\else\inputencoding{\atf@paperencoding}\fi % as the paper wrote it
  \tikzset{x=1cm, y=1cm}% a picture of the paper's own in it is not drawn in the figure's units
  \atf@paperboxes
  \atf@text\egroup}
% An anchor for links at the top of a block, if \atfset{targets=<prefix>} asks for it
\newcommand\atf@targets{}
\newcommand\atf@target[2]{\ifx\atf@targets\@empty\else\@ifundefined{hypertarget}{}{%
  \raisebox{0.5\dimexpr#1bp\relax}[\z@][\z@]{\hypertarget{\atf@targets:#2}{}}}\fi}

% ---- Labels wider than their room, which another font than the exported one can make them ----
% TikZ typesets the text of a node into a box; \atf@fit runs after that and before the node is placed,
% and scales the box if it is too wide. A label that fits is not touched. What is measured inside the
% groups of a node and used outside them is global.
\newif\ifatf@check \atf@checktrue
\newif\ifatf@shrink \atf@shrinktrue
\pgfkeys{/atf/overflow/.is choice,
  /atf/overflow/shrink/.code={\atf@checktrue\atf@shrinktrue},
  /atf/overflow/warn/.code={\atf@checktrue\atf@shrinkfalse},
  /atf/overflow/off/.code=\atf@checkfalse,
  /atf/targets/.store in=\atf@targets,
  % In bp, with or without the unit; empty for the figure's own
  /atf/min size/.code={\if\relax\detokenize{#1}\relax\let\atf@usermin\@undefined
    \else\pgfmathsetmacro\atf@usermin{#1}%
      \ifpgfmathunitsdeclared\pgfmathsetmacro\atf@usermin{\atf@usermin/1.00375}\fi\fi}}
\newcommand\atf@minsize{7}
\newcommand\atf@id{}
\newcommand\atf@room{16000}
\newdimen\atf@ratio % the smallest room/width among the label's lines; 1pt stands for 1
\newdimen\atf@floor % the smallest scale their font sizes allow
\newdimen\atf@scale % the scale chosen
\newdimen\atf@smallest
\newcount\atf@shrunk
\newcount\atf@wide
\newcommand\atf@startfigure{\atf@keepscriptspaces
  \edef\atf@paperboxes{\fboxsep=\the\fboxsep\relax \fboxrule=\the\fboxrule\relax}% for its own text in a label
  \global\atf@shrunk=\z@ \global\atf@wide=\z@ \global\atf@smallest=\p@}
\newcommand\atf@endfigure{\atf@paperscriptspaces\ifnum\atf@shrunk>\z@
  \PackageInfo{a2f-tikz}{Labels shrunk: \the\atf@shrunk, smallest scale
    \the\numexpr100*\atf@smallest/\p@\relax\@percentchar, still too wide: \the\atf@wide}\fi}
\newcommand\atf@startlabel{\global\atf@ratio=\maxdimen \global\atf@floor=\z@}
\newcommand\atf@fitlabel{\atf@startlabel\atf@measure\atf@choosescale\atf@scalebox}
\let\atf@fit\atf@fitlabel
\newcommand\atf@measure{\ifatf@check
  \@tempdima=\dimexpr\p@*\dimexpr\atf@minsize bp\relax/\dimexpr\f@size pt\relax\relax
  \ifdim\@tempdima>0.999\p@ \@tempdima=\p@\fi
  \ifdim\@tempdima>\atf@floor \global\atf@floor=\@tempdima\fi
  \ifdim\wd\pgfnodeparttextbox>\dimexpr\atf@room bp+0.05bp\relax
    \@tempdima=0.97\dimexpr\p@*\dimexpr\atf@room bp\relax/\wd\pgfnodeparttextbox\relax % clear of the border
    \ifdim\@tempdima<\atf@ratio
      \global\atf@ratio=\@tempdima
      \xdef\atf@tightest{{\the\wd\pgfnodeparttextbox}{\atf@room bp}{\atf@id}}%
    \fi
  \fi\fi}
\newcommand\atf@choosescale{%
  \atf@scale=\p@
  \ifdim\atf@ratio<\maxdimen
    \ifatf@shrink \atf@scale=\ifdim\atf@ratio<\atf@floor \atf@floor\else\atf@ratio\fi\fi
    \ifdim\atf@scale<\p@
      \global\advance\atf@shrunk\@ne
      \ifdim\atf@scale<\atf@smallest \global\atf@smallest=\atf@scale\fi
    \fi
    \expandafter\atf@report\atf@tightest
  \fi}
\newcommand\atf@report[3]{% {width}{room}{id}
  \@tempdima=\dimexpr#1*\atf@scale/\p@-#2\relax
  \ifdim\@tempdima>0.05bp
    \global\advance\atf@wide\@ne
    \@tempcnta=\numexpr\@tempdima/6578\relax % tenths of a bp, printed as <whole>.<tenth>
    \@tempcntb=\@tempcnta \divide\@tempcntb 10
    \PackageWarning{a2f-tikz}{\if\relax\detokenize{#3}\relax A label\else Label '#3'\fi\space is
      \the\@tempcntb.\the\numexpr\@tempcnta-10*\@tempcntb\relax bp too wide for its place}%
  \fi}
% \scalebox and not a TikZ transformation, which would leave links where the unscaled text had them (pdfTeX, LuaTeX)
\newcommand\atf@scalebox{\ifdim\atf@scale<\p@
  \setbox\pgfnodeparttextbox=\hbox{\scalebox{\strip@pt\atf@scale}{\box\pgfnodeparttextbox}}\fi}

% \atflines{\node ...; \node ...;}: the lines of one label, which shrink by one factor. Each text is
% typeset once and its box kept; when all are measured, the same nodes are drawn around the boxes.
% The braces are not read as an argument, which would fix the category codes of babel's shorthands.
\newcount\atf@line
\newcommand\atflines{\begingroup
  \atf@startlabel
  \global\atf@line=\z@
  \let\node\atf@keepnode
  \let\atf@fit\atf@keepline
  \afterassignment\atf@openlines\let\atf@next= }
\newcommand\atf@openlines{\bgroup\aftergroup\atf@closelines}
\def\atf@keepnode#1[#2]#3#{% \node[<options>] at (<point>), up to the brace of the text
  \global\advance\atf@line\@ne
  \expandafter\gdef\csname atf@node@\the\atf@line\endcsname{#1[#2]#3}%
  \setbox\z@=\hbox\bgroup
    \let\tikz@path@do@at@end\egroup
    \tikz@path@overlay{node}#1[#2]#3}
\newcommand\atf@keepline{%
  \atf@measure
  \@ifundefined{atf@box@\the\atf@line}{\expandafter\newbox\csname atf@box@\the\atf@line\endcsname}{}%
  \global\setbox\csname atf@box@\the\atf@line\endcsname=\box\pgfnodeparttextbox}
\newcommand\atf@closelines{%
  \atf@choosescale
  \let\atf@fit\atf@placeline
  \let\atf@findtext\@gobble
  \count@=\atf@line
  \global\atf@line=\z@
  \atf@drawlines
  \endgroup}
\newcommand\atf@drawlines{\ifnum\atf@line<\count@
  \global\advance\atf@line\@ne
  \edef\atf@next{\noexpand\tikz@path@overlay{node}%
    \unexpanded\expandafter\expandafter\expandafter{\csname atf@node@\the\atf@line\endcsname}{};}%
  \atf@next
  \expandafter\atf@drawlines\fi}
\newcommand\atf@placeline{%
  \setbox\pgfnodeparttextbox=\box\csname atf@box@\the\atf@line\endcsname
  \atf@scalebox}

% ---- Images ----
% \atfimage[<options>]{<file>}: \includegraphics, which also looks beside the figure's own file
\newcommand\atfimage[2][]{{%
  \@ifundefined{Ginput@path}{\let\Ginput@path\@empty}{}%
  \@ifundefined{CurrentFilePath}{}{\ifx\CurrentFilePath\@empty\else
    \edef\Ginput@path{{\CurrentFilePath/}\unexpanded\expandafter{\Ginput@path}}\fi}%
  \includegraphics[#1]{#2}}}

% ---- Arrowheads: notched, in the color of their line ----
% \atf@px is one unit of the figure's drawing; the tips are drawn in it. On a line the paper's \atfrestyle
% makes wider, beyond 2 units, the head grows with it, and the line stops at its notch so that it does not
% show past the point. Otherwise the head keeps the SVG's size and the line runs under it: shortened, a
% dashed line with a head at its start would begin its dashes elsewhere.
\newdimen\atf@px
\atf@px=0.37795bp
\newdimen\atf@tipunit
\newcommand\atf@tip[5]{% {name}{tip}{half height}{back}{notch}, measured from the end of the line
  \pgfdeclarearrow{
    name={#1},
    parameters={\the\atf@px,\the\pgflinewidth,\atf@grow},
    setup code={%
      \ifnum\atf@grow=\z@ \def\atf@k{1}\else\pgfmathsetmacro\atf@k{\pgflinewidth > 2.1\atf@px ? \pgflinewidth / (2\atf@px) : 1}\fi
      \atf@tipunit=\atf@k\atf@px
      \pgfarrowssettipend{0pt}\pgfarrowssetbackend{#4\atf@tipunit}%
      \ifdim\atf@k\p@>\p@ \pgfarrowssetlineend{#5\atf@tipunit}\else\pgfarrowssetlineend{0pt}\fi
      \pgfarrowshullpoint{#2\atf@tipunit}{0pt}%
      \pgfarrowsupperhullpoint{#4\atf@tipunit}{#3\atf@tipunit}%
      \pgfarrowssavethe\atf@tipunit},
    drawing code={%
      \pgfsetdash{}{0pt}%
      \pgfpathmoveto{\pgfqpoint{#4\atf@tipunit}{#3\atf@tipunit}}%
      \pgfpathlineto{\pgfqpoint{#2\atf@tipunit}{0pt}}%
      \pgfpathlineto{\pgfqpoint{#4\atf@tipunit}{-#3\atf@tipunit}}%
      \pgfpathlineto{\pgfqpoint{#5\atf@tipunit}{0pt}}%
      \pgfpathclose
      \pgfusepathqfill},
    defaults={}}}
\atf@tip{a2f}{0.595}{2.89}{-7.48}{-5.61}
\atf@tip{a2f small}{0.465}{1.9375}{-5.27}{-3.9525}

% An outline whose color runs from one side of a box to the other, which TikZ has no option for: the
% path is drawn once per step of the color, each time clipped to what is left of the box.
% {steps: fraction/color, ...}{from corner}{to corner}{draw options}{path}
\newcommand\atfgradeddown[5]{\atf@graded{#1}{#2}{#3}{#4}{#5}{($(#2)!\atf@f!(#2 |- #3)$)}}
\newcommand\atfgradedright[5]{\atf@graded{#1}{#2}{#3}{#4}{#5}{($(#2)!\atf@f!(#2 -| #3)$)}}
\newcommand\atf@graded[6]{%
  \foreach \atf@f/\atf@c in #1 {%
    \begin{scope}\clip #6 rectangle (#3); \draw[draw=\atf@c, #4] #5;\end{scope}}}

% A figure names the version of this file it was written for
\newcommand\atfrequire[1]{\ifnum#1=${STYLE_VERSION} \else
  \PackageWarning{a2f-tikz}{This figure was exported for version #1 of a2f-tikz.sty, and this is
    version ${STYLE_VERSION}: use the file written beside the figure}\fi}

\tikzset{
  % #1: printed size of one drawing unit, in mm
  % The paper's own TikZ settings (a font, a scale, a style for every picture, path or scope) stay
  % outside the figure: \resizebox scales it whole. Under pdfLaTeX it is read as UTF-8, as written,
  % whatever the paper's input encoding.
  a2f figure/.code={\atf@px=#1mm\relax
    % What the paper's every picture and every scope styles asked for so far (a canvas transform, a
    % transparency group, ...): this key comes first in the figure's options
    \let\tikz@options\pgfutil@empty \tikz@transparency@groupfalse
    \pgftransformreset
    \tikzset{x=#1mm, y=-#1mm, line width=0.4pt, line cap=butt, line join=miter, miter limit=4, solid,
      double=none, opacity=1, text opacity/.append code={\def\atf@textalpha{##1}}, text opacity=1, sharp corners, shorten <=0pt, shorten >=0pt, transform shape=false,
      font={}, text width={}, align=none, minimum width=0pt, minimum height=0pt,
      every node/.style={}, every rectangle node/.style={}, every text node part/.style={},
      every path/.style={}, every scope/.style={}}%
    \iftutex\else\ifdefined\inputencoding\let\atf@paperencoding\inputencodingname\inputencoding{utf8}\fi\fi
    \atf@startfigure},
  a2f figure/.append style={execute at end picture=\atf@endfigure},
  a2f min size/.code={\edef\atf@minsize{\@ifundefined{atf@usermin}{#1}{\atf@usermin}}},
  % An invisible node over a drawn one, so that (name.east) works in your own \draw commands
  a2f box/.style n args={3}{a2f node, minimum width=#1bp, minimum height=#2bp,
    execute at begin node=\atf@target{#2}{#3}},
  % The font the figure was laid out for; \atfset{font=...} overrides it
  a2f font/.code={\def\atf@exported{#1}\atf@setup\atf@usefont\atf@choice},
  % What the document changes in the outline of a block or in an arrow: {kind}{name}
  a2f frame/.code 2 args={\atf@restyle{every block}\atf@restyle{every #1}\atf@restyle{#2}},
  a2f edge/.code 2 args={\atf@restyle{every edge}\atf@restyle{every #1}\atf@restyle{#2}},
  a2f legend/.code n args={3}{\atf@restylelegend{#1}{#2}{#3}},
  a2f script min/.store in=\atf@scriptmin,
  a2f node/.style={inner sep=0pt, outer sep=0pt, shape=rectangle},
  % A line of label text at <size> bp, its baseline on the given point
  a2f text/.style={a2f node, anchor=base, node font=\atffont{#1}, a2f fit},
  a2f mono/.style={a2f node, anchor=base west, node font=\atfmono{#1}, a2f fit},
  % Its name, and how wide it may be around its anchor, in bp
  a2f label/.code 2 args={\edef\atf@id{\detokenize{#1}}\def\atf@room{#2}\atf@findtext{#1}},
  % Once for each node, also when its options name a size twice
  a2f fit/.code=\tikz@addtransform{\atf@fit\let\atf@fit\relax},
}
\endinput
`;

/** A document holding only the figure. */
export function standaloneSource(tikzFile: string): string {
  return String.raw`% The figure on its own: compile with pdflatex, lualatex or xelatex.
% In a paper, load a2f-tikz in the preamble and \input{${tikzFile}} instead.
\RequirePackage{fix-cm}
\documentclass{standalone}
\usepackage{a2f-tikz}
\begin{document}
\input{${tikzFile}}
\end{document}
`;
}
